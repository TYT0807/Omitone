/**
 * 本地自愈「医生」的规则表（`libs/diagnose.js`）里每一条 needle，必须是代码里真发出去过的那句日志。
 *
 * 为什么要这把尺（批次 130）：规则靠 `message.indexOf(needle)` 命中日志环，
 * needle 写错**不会抛、不会红、不会留日志** —— 只会让那一条规则一辈子不触发，
 * 用户点开「诊」看到的永远是「这次没查出问题」。AGENTS §2 #22 记过同一族的现场：
 * 按中文语义猜一组词去数，四格全 0 条。差别在于那次是临时探针，**这次是常驻功能**，
 * 猜错一次就一直错下去。
 *
 * ⚠️ 为什么不用第 32 项的 `emittedNames()` 当唯一真源：它有一条 `/[a-z]/i` 的形状筛
 * （防把选择器当日志名），于是**整句中文**的日志名会被它丢掉 —— 实测
 * `检测到其他浏览器扩展注入了页面资源` 那一条它读不到（418 条里没有）。
 * 放宽它那把尺会把第 32 项的说明书对账顶红，所以这里**复用取法、不复用过滤**：
 * 同一套 `skipOneArg` / `spanLiterals` / `literalAt`，只把「必须含拉丁字母」那一格去掉。
 *
 * 判据（每条都要有一格**只在它身上红**的对照，见 `--selftest`）：
 *   ⚠️ `--selftest` 里「条数不符」与「没点名」这两支以前只打印 `[FAIL]`、不计数，
 *      于是整轮退出码照样 0（批次 343 加判据 10 时撞出来的：新格子当场报红而套件全绿）。
 *      现在两支都计入 `failed` —— 别把它改回去，那等于把这把尺的证人全部静音。
 *   1. 规则的 `needles` 与 `PROGRESS_NEEDLES` 的每一条，必须出现在某个
 *      `emitRuntimeLog(等级, 名字…)` / `appendRuntimeLog(…)` 的**名字那一格**的字面量里
 *      （整句包含即可 —— `study stuck:` 这种前缀写法是合法的）。
 *      ⚠️ 第三枚发射器 `submitWatchdogLog(等级, 名字…, meta)`（`background.js`，批次 512 / 队列 #323）：
 *      它自己 `runtimeLogs.handle({type:'runtime_log_append'})` 写进**同一枚持久环**，参数形状与前两枚同
 *      （第一格等级、第二格名字），所以取法照抄；只认前两枚时，后台交卷看护那 14 枚真名在这把尺里全是"没发过"，
 *      于是这一族的规则**写不进表**——尺的射程比用户的日志环窄，本身就是 #323 那半截账。
 *      第三枚只吃"名字那一格"这一条窄口径，⛔ 放宽成"任何两参调用的第二个字面量"（对照格 CM 钉着）。
 *   2. **注释里的不算**：只在注释里提到过的字样，等于从来没发过。
 *   3. 一条 needle 只许属于**一条**规则（同一条日志点亮两条，四条上限会被同族挤满）。
 *   4. `needles` 不许为空（空 needles 的规则恒不触发，写在表里只是给人误读成"有这条"）。
 *   5. `action` 必须是弹窗 `petDiagAction` 真认的那一种；反过来弹窗认的动作规则表里一条都没有，
 *      也是白挂的按钮（AGENTS §2 #18：声明覆盖的范围与实际走的分支之间的差，不会自己喊出来）。
 *   6. `severity` 必须是 0..3 的整数（界面按 sev0..sev3 上色，越界那一格没有样式）。
 *   7. `title` / `advice` 不许超过 `LIMITS`（超了会被截断，用户看到的是缺半截的句子 ——
 *      用户明确要求过"输出必须有界"）。
 *   8. `selfCheck()` 必须 ok —— 判断层自己的假日志全过才算数（格数由 `selfCheck` 自己报）。
 *   9. 规则表**读不出来**（0 条 / 弹窗源码读不到）→ FATAL，不许打印「0 条问题、全部通过」。
 *  10. 放弃／媒体隔离那一族（名单在 `libs/diagnose.js` 的 `GIVEUP_FAMILY`，正典只此一份）
 *      每一条都要「真发过 + 被某条规则的 needle 命中 + 那条规则 severity ≥ 弹窗/页面那道说话门槛」，
 *      三样各占一格、名单读不出与门槛读不出也各占一格（AGENTS §2 #12：读不出不许塌进别的态）。
 *      为什么只做**点名清单**而不做「所有日志名都要有针」的横切尺：绝大多数日志名本来就不该
 *      长成一条结论，那样一把尺量出来恒红（假红面近八成，见 CHANGELOG 批次 343）——
 *      会误报的守卫和没有守卫一样害人（AGENTS §5 批次 315／316 那条口径）。
 *  11. 按钮那一侧的三样接线（批次 375 / 沙盒局 B 实测）：规则表里每一型 action 在
 *      `popup/pet.js` 的 `DIAG_ACTION_LABEL` 里有字样（双向相等，表读不出单独占一格），
 *      且判断层挑落点用的学习页正则与 `background.js` 的 `STUDY_URL_RE` 逐字同图案同修饰符
 *      （只读到一处 = 没验到，不许当通过）。这三样都在界面上，`selfCheck()` 全绿管不到。
 *  12. 卡片那句话不许承诺按钮做不到的那一步（批次 377 / 队列 #182 用户裁①「改文案，只说做得到的一步」）：
 *      `action:'reload'` 的落点是 `popup/popup.js` 的 `chrome.tabs.reload(学习页)`，**不是**
 *      `chrome.runtime.reload()`，所以 advice 里出现"重载扩展"必须在同一句写明那一发是手动的
 *      （`手动` / `自己` / `按钮不` / `按钮只` / `做不到` / `edge://extensions`）；另一支量
 *      advice 里用书名号引起来的界面字样必须在盘上真找得到（`popup.html` + `pet.js` + `docs/manual.html`
 *      原文里原样能扫到，扫不到要么是真名写错、要么是那张按钮根本不存在）——
 *      这两维一条都没扫到时打印 `none` 而不是「都对得上」（AGENTS §5 批次 315 那条自指空尺）。
 *   12b. **字样维有两面**（批次 378 / 队列 #185）：`advice` 之外，卡片上按完按钮以后印的那句 `note` 也引界面
 *      字样 —— 批次 377 只钉了 advice，同一枚假按钮名（「检测连接」）在 `petDiagAction` 的 note 里又活了整轮。
 *      note 整发取不出（函数改名／删掉）单独占一格 `unreadable`，与 `none`（note 里根本没书名号）不是一格。
 *  13. 挂按钮那一型，**按钮的作用域要够得着它抱怨的那份账**（批次 379 / 队列 #184）：`media-giveup` 的名单在
 *      `WeakMap`（吃 F5）、`task-giveup` 的在 `localStorage`（扛 24 小时），同一枚「重载这一页」不可能两边都治。
 *      种类抄在 `GIVEUP_STORE_PROOF`，每行一枚逐字盘上探针，扫不到整维读不出（AG–AM）。
 *  14. 卡片那句话**指认的那一枚页面，必须是账真正住的那一枚**（批次 380 / 队列 #186）：与 13 分工不同 ——
 *      13 量按钮够不够得着，这一维量话里指的那一页对不对，`action` 为空的型也在射程里。抄的表同规矩
 *      （`PAGE_LANDING_PROOF` + 逐字探针），`none`／`unreadable` 各占一格（AN–AU；AT 与 AU 把探针失灵的两种成因分开钉）。
 *  15. 规则表上方那行**注释里数出来的动作个数**必须等于表里真读到的型数（批次 381 / 队列 #187）。
 *      现场形状不是逻辑错，是**注释从写下那天起就没对过**：`其余三个都是界面里本来就有的按钮`，
 *      而 `git show aeca5ed:libs/diagnose.js` 量回来那一发同样是两型（`reload` + `open-settings`）——
 *      它不是被后来的改动甩下的，是照直觉写的。锚句整行扫不到与数词读不出各占一格（AX／AY），
 *      都不许塌进"没有散文可核 = 通过"；对上那一格是绿控（AV），对不上点名（AW）。
 *  16. **页面那一侧那一发承载了什么**（批次 382 / 队列 #188）：判据 5／11／12／13／14 量的全是弹窗
 *      「本地体检」那张卡片，学习页上那枚气泡历来零尺 —— 于是「卡片那一侧都对得上」会被读成
 *      「医生说的那一句都对得上」。盘上量回来的形状是：气泡只印标题（`let line = String(f.title || '')`）、
 *      advice 唯一的去处是问模型的提示词、五段函数体（`doctorDeliver`／`pagePetSayFrom`／`pagePetSay`／
 *      `pagePetBubbleText`／`petBubbleCap`）零枚按钮零次点击绑定、CSS 还是 `pointer-events:none`，
 *      超出**当时生效那一档**才截断（档位枚数与那两档的值现读 `grep -n "PET_BUBBLE_MAX\|PET_BUBBLE_DOCTOR_MAX" content.js` ——
 *      这一句在批次 396 之前写的是「超过 60 字只留 57 字」，那正是 #205 要立的尺盯的形状：复述一个数就是造一枚没人维护的指针）。
 *      探针枚数不写在这里（那张表 `PAGE_SPEAK_PROOF` 自己数得出），逐字扫回 `content.js` 剥注释那一份（注释里写一句"只印标题"喂不出真绿）；
 *      建议／落点是**从函数体里数出来的**、不是写死 0 —— 有人把 #188 那道裁决落地了，这一维先红并点名。
 *      表空／整份读不到／探针扫不到／函数体取不出各占一格（BE／BF／BD），不许塌进「页面侧没话说」。
 *
 * 用法：
 *   node tools/audit-diagnose-needles.js            // 核真仓库；红了退出非 0
 *   node tools/audit-diagnose-needles.js --selftest // 逐格对照；每格自己说走到没走到
 *   node tools/audit-diagnose-needles.js --dump     // 只印读数（needle 数 / 字面量数 / 动作）
 */
'use strict';

var fs = require('fs');
var path = require('path');

var NAMES = require('./audit-manual-log-names.js');
var ROOT = path.resolve(__dirname, '..');
var DIAGNOSE = path.join(ROOT, 'libs', 'diagnose.js');
var POPUP = path.join(ROOT, 'popup', 'popup.js');
var PET = path.join(ROOT, 'popup', 'pet.js');
var BACKGROUND = path.join(ROOT, 'background.js');
var CONTENT = path.join(ROOT, 'content.js');
// 判据 12 的那张"界面字样都写在哪里"清单：按钮本体在 popup.html，卡片按钮字样在 pet.js，
// 教用户按哪个键的话在说明书里 —— 三份合起来就是盘上能扫到的全部界面字样。
var POPUP_HTML = path.join(ROOT, 'popup', 'popup.html');
var MANUAL = path.join(ROOT, 'docs', 'manual.html');


/**
 * 真源文件：发运行日志的那几份 + 弹窗（她那一族的日志只在弹窗里发）+ 弹窗那份 html。
 * ⚠️ 收进 `popup/popup.html` 这一枚是队列 #202 裁下的 A 档，**批次 399 量到它当时是惰性的**：
 *   `emitNameTexts` 之外那三个消费面都按各自那张表点名的文件筛（`if (!want[rel]) return;`），
 *   表里没点名弹窗 html 时塞进来也进不去 —— 所以管道本身不等于覆盖。
 *   **批次 404 / 队列 #207 起它是活的**：`HINT_RELEASE_PROOF` 第五行 `skip-quiz-popup-note` 点名了它，
 *   判据 18 从此真扫弹窗那句「不用开「已完成任务重学」」。
 * ⇒ ⛔ 但覆盖只到**表里逐行点名的那几句**，别把这一枚 push 读成「弹窗整页已被核过」。
 */
function sourceFiles() {
  var files = [];
  var sliceDir = path.join(ROOT, 'src', 'page');
  fs.readdirSync(sliceDir).filter(function (n) { return /\.js$/.test(n); }).forEach(function (n) {
    files.push(path.join(sliceDir, n));
  });
  files.push(path.join(ROOT, 'content.js'));
  files.push(path.join(ROOT, 'background.js'));
  files.push(POPUP);
  files.push(POPUP_HTML);
  return files;
}

function read(f) { return fs.readFileSync(f, 'utf8'); }

/** 取源那一层按后缀分派剥法（批次 407 / 队列 #210，判断栏裁 C）：只有 `.html`/`.htm` 走 html 口径。 */
function kindOf(rel) { return /\.html?$/i.test(String(rel || '')) ? 'html' : 'js'; }

/**
 * 注释区间（返回逐字符的布尔掩码）。
 * 走一遍状态机：行注释 / 块注释 / 三种引号的字面量。字面量里的 `//` 不当注释起点。
 * ⚠️ 正则字面量里的引号**会让它错位** —— 错位的后果是把真代码标成注释，
 * 于是那一条 needle 报成"没发过"（**响在明处**，不是把闸放开），所以宁可保留这一手。
 * `--selftest` 里 C 格专门测"只在注释里"必须红。
 *
 * @param {string} src 原文
 * @param {'js'|'html'} [kind] **按文件分派**（批次 407 / 队列 #210，判断栏裁 C）：
 *        `html` 才额外认 `<!-- … -->`（没闭合就一路遮到文件尾 —— 宁可多遮，少遮等于把注释读成在场）；
 *        省略或 `js` 时口径**逐字符不变**，历轮钉在 JS 面上的读数不会被这一维顺带翻掉。
 *        ⛔ 只有两枚消费面真吃得到 html：语料里 `.html` 恰两份（`popup/popup.html` 盘上 `<!--` 12 枚、
 *        `docs/manual.html` 30 枚），分派后比 JS 口径多剥 1134 字与 968 字（`.workbuddy/t409-probe3-1fd1c8df.txt`）。
 *        ⚠️ `html` 时**不认 `//` 行注释**（批次 409 / 队列 #212，判断栏裁 A）：HTML 正文里的
 *        `edge://settings/system`、`chrome://extensions` 这类串不是注释，那一支会把同一物理行后面的
 *        **可见字样**一路吃掉 —— 盘上实测手册因此少 575 字活文本，并把真在场的「效率模式」读成缺席。
 *        两盘 html 今天内联 `<script>` 为零（`popup/popup.html` 12 段全是外链、手册 0 段），
 *        所以「脚本块内仍认 `//`」这一支没有对象，刻意不写。块注释那一形（斜杠星开头、星斜杠收尾）保留：
 *        `<style>` 里的 CSS 注释是真的，两盘 html 今天因此仍剥 6797 字与 208 字。
 */
function commentMask(src, kind) {
  var html = kind === 'html';
  var mask = new Array(src.length);
  var i = 0;
  while (i < src.length) {
    var c = src[i];
    if (html && c === '<' && src[i + 1] === '!' && src[i + 2] === '-' && src[i + 3] === '-') {
      var close = src.indexOf('-->', i + 4);
      var end = close < 0 ? src.length : close + 3;
      for (var h = i; h < end; h++) mask[h] = true;
      i = end;
      continue;
    }
    if (!html && c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') { mask[i] = true; i++; }
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { mask[i] = true; i++; }
      mask[i] = true; mask[i + 1] = true; i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      var lit = NAMES.literalAt(src, i);
      if (!lit) { i++; continue; }
      for (var k = i; k < lit.end; k++) mask[k] = false;   // 字面量内部绝不是注释
      i = lit.end;
      continue;
    }
    i++;
  }
  return mask;
}

/**
 * 代码里「作为日志名发出去过」的那些字面量整句（不做第 32 项那条 `[a-z]` 形状筛）。
 * 三枚发射器：`emitRuntimeLog` / `appendRuntimeLog`（页面与弹窗自己发）、
 * `submitWatchdogLog`（`background.js` 那枚包装器，批次 512 —— 它直接 `runtimeLogs.handle`
 * 写进同一枚持久环，形状同为「等级、名字、元数据」）。⛔ 不许放宽成"任意两参调用"。
 * @returns {{texts:string[], sites:number, dropped:number}}
 */
function emitNameTexts(srcs) {
  var texts = [], sites = 0, dropped = 0;
  srcs.forEach(function (x) {
    var mask = commentMask(x.src, kindOf(x.f));
    var re = /(?:emit|append)RuntimeLog\s*\(\s*|submitWatchdogLog\s*\(\s*/g;
    var m;
    while ((m = re.exec(x.src))) {
      if (mask[m.index]) continue;                       // 注释里的那一句不算发过
      sites++;
      var afterLevel = NAMES.skipOneArg(x.src, re.lastIndex);
      if (afterLevel < 0) { dropped++; continue; }
      var found = NAMES.spanLiterals(x.src, afterLevel, ',)', false, true);
      if (!found.length) { dropped++; continue; }
      found.forEach(function (v) { texts.push(v); });
    }
  });
  return { texts: texts, sites: sites, dropped: dropped };
}

/** 弹窗 `petDiagAction` 真认的动作种类。 */
function uiActionsFrom(popupSrc) {
  var out = [];
  var re = /kind\s*===\s*["']([^"']+)["']/g;
  var m;
  while ((m = re.exec(popupSrc))) out.push(m[1]);
  return out;
}

/**
 * pet.js 里那张按钮字样表的键名（`var DIAG_ACTION_LABEL = { reload: "…", "open-settings": "…" }`）。
 * 读不出交 null —— 表被改名或整块删掉时，这一维是「没验到」，不是「都对齐了」。
 * ⚠️ 只认**声明**那一句（口径同 `reLiteral`，别和它分叉）：全文第一次出现 `DIAG_ACTION_LABEL`
 *   往往是渲染处那句 `DIAG_ACTION_LABEL[f.action]`，从那里往后找 `{` 会把不相干的块读成字样表 ——
 *   反向验证 A2 实测：把声明改名后闸确实红了，但红的是「字样表里没有那一行」（从错的块里数出来的键），
 *   而不是「整块读不出来」。红了 ≠ 点对名；撞上形状合口味的块还会打印「都对得上」。
 */
function labelsFrom(petSrc) {
  var src = String(petSrc || '');
  var decl = /(?:var|let|const)\s+DIAG_ACTION_LABEL\s*=\s*(?:Object\.freeze\(\s*)?\{/.exec(src);
  if (!decl) return null;
  var open = decl.index + decl[0].length - 1;
  var close = src.indexOf('}', open);
  if (close < 0) return null;
  var body = src.slice(open + 1, close);
  var out = [];
  var re = /"?([a-z][a-z-]*)"?\s*:/g;
  var m;
  while ((m = re.exec(body))) out.push(m[1]);
  return out;
}

/**
 * 取某一枚「正则字面量常量」的图案与修饰符（`var X = /pat/flags;`）。
 * 读不出交 null：把"没找到定义"读成"两边不一样"会指错方向，读成"两边都一样"就是空尺。
 */
function reLiteral(src, varName) {
  var m = new RegExp('(?:var|let|const)\\s+' + varName + '\\s*=\\s*/((?:\\\\.|[^/\\\\])+)/([a-z]*)').exec(String(src || ''));
  return m ? { source: m[1], flags: m[2] } : null;
}

/**
 * 她自己开口那一道门的门槛 —— **从页面源码读回来**，测试台与工具里都不写死第二份（AGENTS §2 #23）。
 * 读不出交 null，由判据 10 那一格单独说话。
 */
function minSpeakFrom(src) {
  var m = /DOCTOR_MIN_SEVERITY\s*=\s*(\d+)/.exec(String(src || ''));
  return m ? Number(m[1]) : null;
}

/**
 * 判据 12 的界面字样落点：把「按钮真身写在哪几份文件里」拼成一枚 haystack。
 * 三份全都读不到才交 null（这一维算没验到，单独说话）；只读到一两份照常比，
 * 但少读到的那一份会在 ok 行里点名 —— 否则改天手册改名，这一维会静默缩射程。
 *
 * ⚠️ 拼之前**逐份按文件种类剥注释**（批次 409 / 队列 #212）：这一维原来直接拼原文，于是
 * `popup/popup.html` 里那枚按钮一旦被人写进 `<!-- -->`，用户看不见它、尺照样读成「盘上有这个东西」
 * —— 真注入一枚（把写着「效率模式」那一整行包进 HTML 注释）在原文面上**一条都不红**，
 * 在剥注释面上立刻点名（`.workbuddy/t409-knife-1fd1c8df.txt` 刀④，含"同一次注入把面退回原文 ⇒ 红 0 条"的对照腿；`t409-probe4` 那一发因靶字样在三份里多处出现、不作证）。这就是 AGENTS §2 第 12 条那张
 * 「注释里的不算」的假在场的脸，只是这一维压根没剥。交回的 `stripped` 是给 ok 行当证人的：
 * 少了那个数，「接了剥注释」这件事和「没接」在打印上一模一样。
 */
function uiHaystack(parts) {
  var got = [];
  var miss = [];
  var stripped = 0;
  parts.forEach(function (p) {
    if (!p.src || !p.src.length) { miss.push(p.f); return; }
    var mask = commentMask(p.src, kindOf(p.f));
    var kept = '';
    for (var i = 0; i < p.src.length; i++) if (!mask[i]) kept += p.src.charAt(i);
    stripped += p.src.length - kept.length;
    got.push(p.f + '\n' + kept);
  });
  return { text: got.length ? got.join('\n') : null, missing: miss, stripped: stripped };
}

/**
 * 判据 17 的手册对照面（批次 413 / 队列 #216）：这一维吃的是**剥注释那一份**，不是原文。
 * 手册 `docs/manual.html` 盘上有 30 枚 `<!-- -->`（968 字）与 `<style>` 里 4 枚块注释（208 字），
 * 写在注释里的句子打印出来看不见 —— 拿原文当"手册教过"，医生就会照着一句用户读不到的出路说自己写全了
 * （与判据 12 的「按钮被注释掉字样维照旧绿」同一张脸，换了一维）。
 * ⚠️ **不另写一份剥法**：直接复用 `commentMask(src, kindOf(...))`（`.html` 那一路不认 `//`，
 * 批次 409 判据 A），所以 `<code>edge://extensions</code>` 与 `href="https://…"` 这类**可见正文**
 * 一个字都不被吃（盘上量回：手册 223 段 `<code>` 共 6967 字，被掩码命中 **0 字**；
 * `.workbuddy/t413-probe-1fd1c8df.txt`）。
 * `raw` 与 `stripped` 一起交回是给判定当**成因证人**用的：字样在原文扫得到而剥面扫不到 = 只活在注释里，
 * 处置是把那句搬进正文；两面都扫不到 = 被搬走或改写，处置是同步表与手册 —— 两件事方向相反，不许共格（§2 #12）。
 *
 * @param {string} src 手册原文（读不到传空串）
 * @returns {{visible:string, raw:string, stripped:number}}
 */
function manualFace(src) {
  var raw = (typeof src === 'string') ? src : '';
  if (!raw.length) return { visible: '', raw: '', stripped: 0 };
  var mask = commentMask(raw, kindOf(MANUAL));
  var kept = '';
  for (var i = 0; i < raw.length; i++) if (!mask[i]) kept += raw.charAt(i);
  return { visible: kept, raw: raw, stripped: raw.length - kept.length };
}

/**
 * 卡片 note 的射程（批次 378 / 队列 #185）：`petDiagAction()` 返回的 `note` 是**按完按钮之后印在卡片上的那一句**，
 * 它也用「」引界面字样 —— 批次 377 只钉了 `advice`，于是同一枚假按钮名（「检测连接」）在 note 那一面又活了整轮。
 * 只取函数体里的字符串字面量，注释里提过的不算（同 §2 开头那条「注释里的不算」）。
 * 函数改名／整块删了 → 交 `null`：这一维算没验到，**单独说话**，不许塌进「都对得上」（AGENTS §2 #12）。
 * @param {string} src popup/popup.js 的源码
 * @returns {string[]|null}
 */
function cardNotesFrom(src) {
  if (!src || !src.length) return null;
  var at = src.indexOf('function petDiagAction(');
  if (at < 0) return null;
  var open = src.indexOf('{', at);
  if (open < 0) return null;
  var depth = 0, end = -1;
  for (var i = open; i < src.length; i++) {
    var ch = src.charAt(i);
    if (ch === '"' || ch === "'") {          // 字符串里的花括号不许参与配平
      var q = ch;
      for (i++; i < src.length; i++) { if (src.charAt(i) === '\\') { i++; continue; } if (src.charAt(i) === q) break; }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) return null;
  var body = src.slice(open, end);
  var out = [];
  var re = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g, m;
  while ((m = re.exec(body))) {
    var lit = m[1] === undefined ? m[2] : m[1];
    if (lit.indexOf('「') >= 0) out.push(lit);
  }
  return out;
}

// ---- 判据 12 的两张表 ----
// 键是规则表里的 action。表里没有的型这一维**不判**：读得出的是"这型没有已知的越界写法"，
// 不是"它一定诚实"——别把缺行读成通过（AGENTS §2 #12 那一族）。
// `does` / `wants` 是红话里那句"按钮真做什么 / 这句话要它做什么"的出处，改代码要同步改这里。
var PROMISE_BAN = {
  reload: {
    re: /(?:重载|重新加载)[^，。；、—\n]{0,6}(?:扩展|插件)/,
    does: '「重载这一页」只走 popup/popup.js 的 chrome.tabs.reload(学习页)',
    wants: '重载扩展本体（chrome.runtime.reload，得人去 edge://extensions）'
  }
};
// 同句出现任一标记 = 那句话自己讲清了"这一发按钮不做"，放行（绿控 Z 格钉的就是它）。
var MANUAL_MARK = /手动|自己|按钮不|按钮只|做不到|edge:\/\/extensions/;
var MANUAL_HINT = '手动／自己／按钮不／按钮只／做不到／edge://extensions';
// advice 里用书名号引起来的界面字样（「…」）。引的是"用户要在盘上找的那个东西"，
// 所以它必须能在 popup.html／pet.js／manual.html 里原样扫到。
var QUOTED_RE = /「([^」\n]{1,14})」/g;
// 盘上确实扫不到但合法的字样，逐条留名并写清为什么盘上没有。**现在为空** ——
// 加一条等于给这把尺开一个洞，没有理由就不要往这里塞。
var QUOTED_UI_EXEMPT = {};

// ---- 判据 13（批次 379 / 队列 #184「那一行挂的按钮治不了它」）----
// 现场形状：`media-giveup` 与 `task-giveup` 挂的是**同一枚**「重载这一页」按钮，可这两份"名单"
// 一份在内存一份在盘 —— `WeakMap` 跟着页面一起没，`localStorage` 活过整页重载
// （AGENTS §2 第 19 条：跨口径读数不许比大小）。所以同一枚按钮在一型身上是真出路、在另一型身上是白按。
// 这一维不判"文案好不好"，只判**按钮的作用域够不够得着它抱怨的那份账**。
// ⚠️ 表抄在守卫脚本里而不进 `libs/diagnose.js`：判断层是要注入页面的运行代码，不带货比元数据
//    （§2 第 4 条只禁止"内联提示词／API 地址"，这类取证表不属于它管的那一份真源）。
//    抄的代价由盘上复量兜：每行的 `probe` 必须逐字扫得到，扫不到就是 `unreadable`，不许读成通过。
var GIVEUP_STORE_PROOF = [
  {
    code: 'media-giveup', kind: 'memory', where: 'src/page/40-media.js',
    probe: 'this._mediaQuarantine = new WeakMap()',
    says: '隔离表是 WeakMap，随页面一起没 —— 重载这一页真能放行'
  },
  {
    code: 'task-giveup', kind: 'disk', where: 'src/page/64-tasks-loop.js',
    probe: 'localStorage.setItem(this._taskGiveUpStoreKey',
    says: '放弃名单落 localStorage（24 小时 TTL），整页重载以后照旧 —— 重载这一页碰不到它'
  },
  {
    code: 'disc-giveup', kind: 'disk', where: 'src/page/65-discussion.js',
    probe: 'localStorage.setItem(this._discussionStoreKey',
    says: '"讨论已发"也落盘；这一型本来 `action` 为空、不挂按钮，所以只登记落点不参与红绿'
  }
];
// 先判否定式再判肯定式：`重载这一页不清这份名单` 里 重载 与 清 之间只隔三个字，
// 单用肯定式正则会把"要修的那一句"读成"它承诺能清"—— 那一刀就永远砍不到本尊。
var GIVEUP_KEPT_SAYS = /重载[^，。；、\n]{0,8}(?:不清|不会清|不取消|不会取消|照旧|仍旧|照样)/;
var GIVEUP_CLEAR_SAYS = /重载[^，。；、\n]{0,6}(?:清|放行|解除|恢复|忘掉)/;

/**
 * 判据 13 的取证面：把表里点到的那几份切片读回来，**剥掉注释**再交出去 ——
 * 否则「重载会清名单」这种写在注释里的旧说法能把探针喂成假绿（同一族：C 格量的是"只在注释里"）。
 * 只读表里点名的那几份，不通读全书（AGENTS §0「别通读代码」）。
 */
function giveupSrcFrom(srcs, rows) {
  var want = {};
  (rows || GIVEUP_STORE_PROOF).forEach(function (r) { if (r && r.where) want[r.where] = true; });
  var out = {};
  (srcs || []).forEach(function (x) {
    var rel = path.relative(ROOT, String(x.f || '')).split(path.sep).join('/');
    if (!want[rel]) return;
    var src = String(x.src || '');
    var mask = commentMask(src, kindOf(rel));
    var keep = '';
    for (var i = 0; i < src.length; i++) if (!mask[i]) keep += src[i];
    out[rel] = keep;
  });
  return out;
}

/**
 * 判据 14 的取证面：把表里点到的那几份文件读回来，**剥掉注释**再交出去 ——
 * 同 `giveupSrcFrom` 的理由：写在注释里的旧说法能把探针喂成假绿。只读表里点名的那几份。
 */
function landingSrcFrom(srcs, rows) {
  var want = {};
  (rows || PAGE_LANDING_PROOF).forEach(function (r) {
    (r && r.probes ? r.probes : []).forEach(function (p) { if (p && p.where) want[p.where] = true; });
  });
  var out = {};
  (srcs || []).forEach(function (x) {
    var rel = path.relative(ROOT, String(x.f || '')).split(path.sep).join('/');
    if (!want[rel]) return;
    var src = String(x.src || '');
    var mask = commentMask(src, kindOf(rel));
    var keep = '';
    for (var i = 0; i < src.length; i++) if (!mask[i]) keep += src[i];
    out[rel] = keep;
  });
  return out;
}

// ---- 判据 14（批次 380 / 队列 #186「话里指的那一页喂不到它」）----
// 现场形状：`course-home-unreadable` 说的是「刷新课程首页再看一次」，而盘上量到的是两件事：
//   ① 首页那份进度是**后台自己拼地址抓的**（`background.js` 的 `COURSE_HOME_BASE`），不是读用户开着的那一枚首页；
//   ② 答案记在**学习页内存**那份 `_courseProbeCache` 里，只有课程尽头那一发 `force` 会重新问一次。
// 所以刷新首页一个字都改变不了，真正会重新触发的是**重载学习页**那一枚 —— 用户照那句话做完，看到的还是同一条。
// ⚠️ 句式表按「首页／学习页」写死（这两枚是盘上真被点名的页面）；将来某一行要指别的页面，
//    给那一行自带 `ask`／`denies`／`retrigger`／`denyThis` 覆盖，别放宽全局那四条。
var LANDING_ASK_HOME = /(?:刷新|重新加载|重载)[^，。；、—\n]{0,8}首页/;
var LANDING_DENIED_HOME = /(?:刷新|重新加载|重载)[^，。；、—\n]{0,8}首页[^，。；、—\n]{0,8}(?:没用|无用|不管用|治不了|不解决|不吃|喂不到|管不到|无关)/;
var LANDING_RETRIGGER = /(?:刷新|重新加载|重载)[^，。；、—\n]{0,8}(?:学习页|这一页)[^，。；、—\n]{0,12}(?:重新问|再问|才会问|会重新|再抓|重新抓)/;
var LANDING_DENY_THIS = /(?:刷新|重新加载|重载)[^，。；、—\n]{0,8}(?:学习页|这一页)[^，。；、—\n]{0,8}(?:没用|无用|不管用|治不了|不解决|白刷)/;
// 课程尽头那一族共用的三枚探针：地址在后台拼 / 账记在学习页内存 / 尽头那一发确实重新问。
var HOME_FETCH_PROOF = [
  { where: 'background.js', probe: "var url = COURSE_HOME_BASE + '?courseid='" },
  { where: 'src/page/64-tasks-loop.js', probe: 'this._courseProbeCache = {' },
  { where: 'src/page/64-tasks-loop.js', probe: 'this._askCourseProbe(now, [{ courseId: cid, clazzId: clazz }], true)' }
];
var PAGE_LANDING_PROOF = [
  {
    code: 'course-home-unreadable', kind: 'self-fetch', probes: HOME_FETCH_PROOF,
    says: '首页进度是后台自己拼地址抓的，答案记在学习页内存那份 `_courseProbeCache` 里 —— 刷新用户开着的那一枚首页喂不到它，重载学习页才会重新问一次'
  },
  {
    code: 'course-home-need', kind: 'self-fetch', probes: HOME_FETCH_PROOF,
    says: '同一族：这一型的「任务点 X/Y」也来自后台那一发 fetch，不是从用户开着的首页读回来的'
  },
  {
    code: 'stuck', kind: 'tab-read', probes: [{ where: 'popup/popup.js', probe: 'await withTimeout(chrome.tabs.reload(pick.tabId)' }],
    says: '「重载这一页」真 reload 的是判断层挑中的那一枚（有学习页就先重载学习页），这一型的账就在这一页的文档里'
  }
];

// ---- 判据 15（批次 381 / 队列 #187「注释里数的那几个和表里的对不上」）----
// 锚句只认「`action` 那一行注释里出现"其余…"」这一种写法；将来换了措辞就是 AX 那一格说话，
// 不许放宽成正则随便抓个数字（那会把别处的数字当成这句承诺）。
// ⚠️ 这一维取证**不许剥注释**（判据 13/14 的取证面都要剥）—— 被核的对象本身就是注释。
var ACTION_PROSE_LINE = /action[：:][^\n]{0,80}其余[^\n]*/;
var ACTION_PROSE_NUM = /其余([一二两三四五六七八九十百\d]+)([个种])/;
var CN_NUM = {
  '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
};

/**
 * 把注释里的中文数词换成阿拉伯数字，让读回的那句和表里的型数能在一条消息里并排印出来。
 * @returns {string} 认不出交空串（不猜），由调用方那一格单独说话
 */
function cnToArabic(word) {
  if (/^\d+$/.test(word)) return word;
  if (CN_NUM[word] !== undefined) return String(CN_NUM[word]);
  if (word.length === 2 && word[0] === '十' && CN_NUM[word[1]] !== undefined) return String(10 + CN_NUM[word[1]]);
  return '';
}

// ---- 判据 16（批次 382 / 队列 #188「页面那一侧对全部结论都是 silent」）----
// 判据 5/11/12/13/14 量的**全是弹窗「本地体检」那张卡片**：按钮接不接得住、那句话引的界面字样在不在盘上、
// 落点够不够得着那份账。学习页上那一发气泡历来零尺 —— 于是「卡片那一侧都对得上」会被读成「医生说的
// 那一句都对得上」，而页面这一侧压根不印建议、不挂落点（AGENTS §2 #12：这一格不单独占着就会塌进旁边那格）。
// 形状（2026-12-15 从 content.js 量回来，表里每一枚都逐字抄）：
//   气泡初值只取标题 → 模型回话整句替换 → 说出去那一发只带文字 → advice 唯一的去处是问模型的提示词
//   → 低于门槛的型一个字都不说 → 问回来的整句先被 280 字截一刀 → 超过档位只留「档位 − 3」字加省略号
//   → 气泡那一格消费的就是那一份上限
//   （最后那枚是批次 389 / 队列 #194 加的：上限搬进 `pagePetBubbleText` 之后，"搬走了但调用点自己抄一份"
//    只钉前一枚是绿的，而那正是本条要防的分家。`ask-cap` 那一枚是批次 393 / 队列 #193 加的（现排倒数第三）：#193 登记时量到
//    「A 档改的就是那一枚常量，而 tools/ 里一个字都不钉它」—— 判据 16 会绿着把台账留成假话。
//    `doctor-cap` 与 `say-cap` 是批次 396 / 队列 #193 **裁定落地**那一轮加的：作者裁「气泡单独分档」之后，
//    盘上多出两样东西 —— 一枚医生档常量、一「这一句实际生效的是哪一档」的取证格。
//    只钉通用档那两枚的话，「分档根本没落地」「档位算了却没地方读」两种坏法都还是绿的（§2 #12）。）
var PAGE_SPEAK_PROOF = [
  {
    key: 'title-only', says: '气泡那句话的初值只取结论标题',
    probe: "let line = String(f.title || '');"
  },
  {
    key: 'relay', says: '模型回话是整句替换（建议只能经转述进来）',
    probe: "if (a && a.ok === true && a.text) line = String(a.text);"
  },
  {
    key: 'say-shape', says: '说出去那一发只带文字，不带建议也不带落点，且带的是医生那一档',
    probe: "const said = pagePetSayFrom('diagnose', '体检：' + line, DOCTOR_SAY_MS, '', '', '', PET_BUBBLE_DOCTOR_MAX);"
  },
  {
    key: 'advice-to-prompt', says: 'advice 在页面侧唯一的去处是问模型那一句提示词',
    probe: "'\\n依据：' + String(f.evidence || '') + '\\n建议：' + String(f.advice || '');"
  },
  {
    key: 'gate', says: '低于说话门槛的型在学习页一个字都不说',
    probe: "if (!(Number(f.severity) >= DOCTOR_MIN_SEVERITY)) return doctorMark('quiet');"
  },
  {
    // 批次 393 / 队列 #193：这一枚进表之前，全域 `grep -rn "DOCTOR_ASK_MAX_CHARS" tools/` 命中 **0 处** ——
    // 把封顶压到看得见的水位那一档改完，整维照旧绿，只把下面 `cap` 那句写死的行为说明留成假话。
    key: 'ask-cap', says: '模型回话先按 280 字截一刀，那一句才轮到气泡的档位',
    probe: "const DOCTOR_ASK_MAX_CHARS = 280;"
  },
  {
    key: 'cap', says: '气泡超过实际生效的那一档只留「档位 − 3」字加省略号',
    probe: "return clean.length > cap ? clean.slice(0, cap - 3) + '…' : clean;"
  },
  {
    // 批次 396 / 队列 #193（B 档落地）：医生档是一枚**常量**，不是散在调用点的数 ——
    // 把它换成读自环境或干脆删掉，`cap` 与 `say-shape` 两枚都还绿（那两枚钉的是形状，不是档位存在）。
    key: 'doctor-cap', says: '医生那一档的上限真有一枚常量钉着（78 字）',
    probe: "const PET_BUBBLE_DOCTOR_MAX = 78;"
  },
  {
    // 批次 389 / 队列 #194：那一刀搬进 `pagePetBubbleText` 之后，"气泡真消费它"要单独钉一枚 ——
    // 只钉上一枚的话，把调用点改回自己抄一份上限，两枚一起还绿，而那正是本条要防的分家。
    key: 'cap-wired', says: '气泡那一格消费的就是那一份上限（可见文本与归因格同源）',
    probe: "bubble.textContent = pagePetBubbleText(clean, max);"
  },
  {
    // 批次 396 / 队列 #193：分档之后「屏幕上那一句有多长」不再由一枚常数解释 ——
    // 取证面必须能读回**这一句实际生效的是哪一档**，否则现场只能看到一串字符数、分不清是没分档还是档被改小。
    key: 'say-cap', says: '生效档位逐句覆写进取证格（与 sayLine 同一拍）',
    probe: "pagePet.host.dataset.sayCap = String(petBubbleCap(max));"
  }
];
// 五段函数体：页面那一发经过的全部路径（气泡上限那一发是批次 389 搬进去的第四段，
// 档位那一发是批次 396 为队列 #193 立的第五段 —— 上限怎么定出来的也要在这几段之外有处可查）。
var BUBBLE_BODIES = [
  { name: 'doctorDeliver', marker: 'async function doctorDeliver' },
  { name: 'pagePetSayFrom', marker: 'function pagePetSayFrom(name, line, ms, period, band, fam, max)' },
  { name: 'pagePetSay', marker: 'function pagePetSay(text, ms, max)' },
  { name: 'pagePetBubbleText', marker: 'function pagePetBubbleText(text, max)' },
  { name: 'petBubbleCap', marker: 'function petBubbleCap(max)' }
];
var BUBBLE_LANDING_PROBE = ['addEventListener', 'onclick', 'createElement("button")', "createElement('button')", 'pointer-events:auto'];

// 判据 17（批次 383 / 队列 #189）：医生那句建议里该给的出路，与手册教的那几条逐字对得上。
// 这一维只钉**手册已经写给用户、却没有出现在 advice 里**的那几条出路 —— 书名号里的界面字样另有
// 判据 12 的「字样维」承重（那条核的是"引起来的按钮名盘上真找得到"），这里不重复钉，免得同一句话两把尺各红一次。
// ⚠️ 一枚 `remedy` 必须能在 `docs/manual.html` 里**逐字**扫到：手册把那一句改写或搬走，这一维单独红（不许读成通过）。
// ⚠️⚠️ **这一维的射程 = 这张表的射程**，不是全书 24 型的射程。批次 391（队列 #196）把三档都按盘上量过再裁：
//    · **A 扩表（逐型对手册）否**：判据 17 要成立，同一枚字样必须**同时**逐字见于手册与该型 advice。
//      只读探针（`.workbuddy/t391-probe3-1fd1c8df.js`，一个字节不写产品）量回 24 型里 **14 型连 6 字共用字样
//      都没有**；剩下 10 型共用的全是书名号 label 与碎片（`「重载这一页`／`点一下「开始`／` 24 小时`／
//      `的作业或考试`／`载学习页那一`），逐型看过没有一型能凑出第二枚"出路"⇒ 扩面＝一次性造 ~24 枚假红。
//    · **B 加反方向（advice 的出路短句必须逐字见于手册）否**：盘上 advice 带出路标记的短句 **12 枚（散在 10 型里），
//      手册逐字命中 0**；而这 12 枚按名词逐枚回扫，11 枚手册**实质都教过**（验证码／讨论回复／下一节／`edge://extensions`…），
//      只是措辞不同；剩 1 枚（`unsupported`「这类任务点先手动做一次」）探针认不出对应名词 —— 这一格既不许读成"教过"
//      也不许读成"没教"（§2 #12），它不影响结论：**逐字反方向今天就是 0/12，装上即一台恒误报机**。
//      （该问的真问题是「advice 承诺的事做不做得到」，钥匙是**能力**不是手册字样，
//      由判据 13／16／18 与 `PROMISE_BAN` 各按自己的键承重，不在这里重复钉。）
//    · **C 采**：这一维是**人维护的同步表**，手册新教一条出路就手工加一行；射程的分母由代码现算进绿话，不手抄。
// ⚠️ 表里第三栏批次 391 换过一次血：原来的 `says` 两枚值**都不是手册的原话**（盘上写的是那句
//    「到上限了日志会直说，想继续就手动进下一门，或者关掉再打开刷课重新起账」，表里却记成
//    「到上限时手动挑下一门」与「换课账本在 sessionStorage…」），而判据 17 一个字都不读这一栏 ——
//    假出处 + 零尺，正是 §2 #19/#21 那一族。换成 `manualLine`（手册**逐字**原话）并上尺。
var REMEDY_MANUAL_LINE = '到上限了日志会直说，想继续就手动进下一门，或者关掉再打开刷课重新起账';
var REMEDY_COVER = [
  { code: 'switch-budget', remedy: '手动进下一门', manualLine: REMEDY_MANUAL_LINE },
  { code: 'switch-budget', remedy: '关掉再打开刷课重新起账', manualLine: REMEDY_MANUAL_LINE }
];

// ---- 判据 18（批次 384 / 队列 #190「日志里那句 hint 把开关写成出路」）----
// 给用户指出路的话一共有四条，前三条各有尺：弹窗按钮（判据 13）、页面气泡（判据 16）、医生 advice
// （判据 17）。**第四条是日志行自己带的 `hint`** —— 它由页面代码直接发进面板，不经过按钮也不经过规则表，
// 历轮零尺。于是 #184 把 advice 修完了，同一句假出路仍原封不动躺在 hint 里（AGENTS §2 #12：这一格不单独
// 占着，就会被读成「医生那句话已经修干净了」）。
// 这一维不判文案好不好，只判**这句话点名的那枚开关，够不够得着它承诺放行的一本账**。
// 盘上量到的形状（按史实，2026-12-14 批次 383 那一轮量回）：能放行一枚放弃记录的路只经过 `64-tasks-loop.js` 那四枚函数体，
// 全盘调 `_clearTaskGiveUp(` 的只有 `src/page/90-console-api-startup.js` 一处，四枚函数体对
// `configs.restudy` 逐字命中 **0** 次 —— 所以当时那句「弹窗『已完成任务重学』…立刻恢复」是假出路。
// ⚠️ 表抄在守卫脚本里而不进运行代码（同判据 13 的理由）；抄的代价由盘上复量兜：每行 `needle` 必须逐字扫得到。
// ⚠️ 正控那一行（`finished-rescan-advice`）是**故意留在表里的真话**：它同样点名这枚开关，而它指的那条路
//    真读 `configs.restudy`。修完 #190 之后前两条退出射程，若没有这一行，整维会塌成 `none` = 一把不再承重的尺。
// ⚠️ 批次 384 修完 #190，前两行的 `needle` 当场按盘上原话重锚成**否认式**（「…管不到这本账」），从此走
//    `hintDeny` 那一格、退出射程 —— 前两行的 `names`／`configKey`／`path` 一律**保留不许抹**：抹掉就是
//    把假话改回真话以后再也没人盯，回归会静默通过（BT 那一格证的就是这条豁免只在同句成立）。
// ⚠️ 第 4 行 `giveup-unit-hint`（批次 392 / 队列 #197）的 `names` 是**简称** `重学`，与前三行的全名不同一档：
//    咬过用户的那句原话写「配好链路后请开重学把这节补回来」，一个字都不带「已完成任务」——按全名配表，
//    退回假话那一发连射程都不进、整维照旧绿（批次 392 反向验证据盘量过，另见 `tools/README.md` 第 35 项）。
var GIVEUP_RELEASE_PATH = [
  { file: 'src/page/64-tasks-loop.js', marker: '_isTaskGivenUp: function' },
  { file: 'src/page/64-tasks-loop.js', marker: '_releaseTaskGiveUp: function' },
  { file: 'src/page/64-tasks-loop.js', marker: '_releaseGivenUpIfRecovered: function' },
  { file: 'src/page/64-tasks-loop.js', marker: '_clearTaskGiveUp: function' }
];
var HINT_RELEASE_PROOF = [
  {
    key: 'parked-24h-hint', where: 'src/page/62-tasks-run.js',
    needle: '只有控制台 xxtAI.clearTaskGiveUp() 立刻放出来（弹窗「已完成任务重学」管不到这本账）',
    names: '已完成任务重学', configKey: 'restudy', path: GIVEUP_RELEASE_PATH,
    says: '放行一枚放弃记录只经过 `64-tasks-loop.js` 那四枚函数体（号现读 `grep -n "_clearTaskGiveUp(" src/page/*.js content.js popup/popup.js`），它们一个字都不读这枚开关'
  },
  {
    key: 'parked-24h-note', where: 'src/page/62-tasks-run.js', raw: true,
    needle: '只有控制台 `xxtAI.clearTaskGiveUp()` 能立刻清掉；弹窗「已完成任务重学」管不到这本账',
    names: '已完成任务重学', configKey: 'restudy', path: GIVEUP_RELEASE_PATH,
    says: '注释是下一轮接手的人读的依据：同一句假话写在注释里同样按盘上读法不成立（同判据 15：被核的对象就是注释，取证面不许剥）'
  },
  {
    key: 'giveup-unit-hint', where: 'src/page/70-quiz-flow.js',
    needle: '不必开「已完成任务重学」——它管不到还没做完的卷子',
    // ⚠️ 这一行的 `names` 用简称 `重学`，跟上面两行不一样：咬过用户的那句原话写的是「请开重学」，
    //    一个字都不带「已完成任务」——按全名扫，退回假话的那一发会直接退出射程、整维照旧绿（批次 392 反向验证实测）。
    names: '重学', configKey: 'restudy',
    path: [
      { file: 'src/page/70-quiz-flow.js', marker: '_resetQuizStateForSkip: function' },
      { file: 'src/page/64-tasks-loop.js', marker: '_gotoNextUnfinishedCatalogLeaf: function' }
    ],
    says: '按住用完后放行这一节的只有「15 秒暂停键 + 复位 + 按目录找下一处未完成」这一串（`restudy` 在这两份文件里逐字命中 0 次，号现读 `grep -c restudy src/page/70-quiz-flow.js src/page/64-tasks-loop.js`），把它写成出路等于让用户去拧一颗不接这条线的旋钮'
  },
  {
    // 批次 404 / 队列 #207：**弹窗那段给用户看的行为复述**也进了这一维，走第三支（散文说不需要 ⇒ 出路必须不读）。
    // ⚠️ 这一行落进来之前先量过一发假红（`.workbuddy/t404-probe-red-1fd1c8df.txt`）：朴素配表时 `hintDenies`
    //   只切名字**后面**那半句，弹窗这句的尾巴是 `」</b>`、一个否认词都没有 ⇒ 被读成"推荐出路"⇒ 要求那条路
    //   真读它 ⇒ `reads=0` ⇒ 对一句真话报 `hint=false-way`；同一行换成假承诺（把 html 在内存里替身）报的是
    //   **同一句红、同一组 stats**（`t404-probe-same-1fd1c8df.js` 实测），所以修的是分档而不是把表行删掉。
    key: 'skip-quiz-popup-note', where: 'popup/popup.html',
    needle: '<b>不用开「已完成任务重学」</b>，那一枚只管平台已判「已完成」的点。',
    names: '已完成任务重学', configKey: 'restudy',
    path: [
      { file: 'src/page/70-quiz-flow.js', marker: '_resetQuizStateForSkip: function' },
      { file: 'src/page/64-tasks-loop.js', marker: '_gotoNextUnfinishedCatalogLeaf: function' }
    ],
    says: '按住到点放手这一串走的是「暂停 + 复位 + 按目录找最前面那条未完成」，`restudy` 在这两份函数体里逐字命中 0 次（号现读 `grep -c configs.restudy src/page/70-quiz-flow.js src/page/64-tasks-loop.js`）'
  },
  {
    key: 'finished-rescan-advice', where: 'libs/diagnose.js',
    needle: '想重刷就去设置里开「已完成任务重学」',
    names: '已完成任务重学', configKey: 'restudy',
    path: [{ file: 'src/page/60-tasks-detect.js', marker: '' }],
    says: '正控：这一句是真的 —— 「已完成」那一拦确实读这枚开关（号现读 `grep -c "configs.restudy" src/page/60-tasks-detect.js`）'
  }
];

/**
 * 这句话是不是在**否认**那枚开关管得到这本账（而不是把它当出路推荐）。
 * 同判据 13 那条规矩：先判否定式再判肯定式 —— 修好的那句写法正是「弹窗『已完成任务重学』管不到这本账」，
 * 它也点名开关；不按同句否认分档的话，**把假话改成真话的那一发会继续红**，
 * 下一轮为了绿灯能做的就只有把否认半句删掉（AGENTS §5「判据自指 = 永远绿的空尺」的反面）。
 * ⚠️ 否认词有**两个位置**（批次 404 / 队列 #207 量到第二型）：「X 管不到这本账」把否认写在名字**后面**，
 *   「不用开 X」把它写在名字**前面**。老那一版只切名字后面的小句，于是弹窗那句真话被读成"推荐出路"、
 *   与一句假承诺报同一发红（`.workbuddy/t404-probe-same-1fd1c8df.js` 实测两发 `stats` 一字不差）。
 *   头部这一族只认「不用／不必／无需／无须／不需要／犯不着 ＋ 开」，**不收裸「别／不要」**：那两枚在
 *   「不要开太大声，开 X 就能重刷」这类句子里会把推荐读成否认 —— 方向反了就是放行假话。
 * @returns {boolean} 点名了开关且同一小句里否认它管用
 */
function hintDenies(needle, names) {
  var s = String(needle || '');
  var i = s.indexOf(String(names || ''));
  if (i < 0) return false;
  var tail = s.slice(i + String(names).length).split(/[，。；、\n]/)[0];
  // 名字前面那一小截同句（在名字之前、且不越过句读与引号尖括号）；引号紧贴名字，取段要**跳过空段**
  var head = s.slice(Math.max(0, i - 12), i).split(/[，。；、\n“”「」<>]/).filter(Boolean).pop() || '';
  return /管不到|不管|治不了|碰不到|不负责|不涵盖|动不了|不吃|不解决|不是/.test(tail) ||
    /(?:不用|不必|无需|无须|不需要|犯不着)\s*(?:去)?开/.test(head);
}

/**
 * 判据 18 的取证面：把表里点名的那几份文件读回来，**默认剥掉注释**（同 `giveupSrcFrom`：
 * 写在注释里的旧说法能把探针喂成假绿），`raw: true` 那一行另走**未剥**那一份 —— 因为它核的对象就是注释。
 * 只读表里点名的那几份，不通读全书（AGENTS §0「别通读代码」）。
 * @param {boolean} raw 未剥注释那一面交 `true`
 */
function hintSrcFrom(srcs, rows, raw) {
  var want = {};
  (rows || HINT_RELEASE_PROOF).forEach(function (r) {
    if (!r) return;
    if (r.where) want[r.where] = true;
    (r.path || []).forEach(function (p) { if (p && p.file) want[p.file] = true; });
  });
  var out = {};
  (srcs || []).forEach(function (x) {
    var rel = path.relative(ROOT, String(x.f || '')).split(path.sep).join('/');
    if (!want[rel]) return;
    var src = String(x.src || '');
    if (raw) { out[rel] = src; return; }
    var mask = commentMask(src, kindOf(rel));
    var keep = '';
    for (var i = 0; i < src.length; i++) if (!mask[i]) keep += src[i];
    out[rel] = keep;
  });
  return out;
}

/**
 * 从源码里取一整段函数体（花括号配对）。标记扫不到交空串 —— 由调用方那一格单独说话，
 * 函数改名或整发删掉不能读成「这一段没有建议」。
 * @returns {string} 命中的那一段原文（含函数头）；取不出交 ''
 */
function bubbleBodyOf(src, marker) {
  var s = String(src || '');
  var i = s.indexOf(marker);
  if (i < 0) return '';
  var j = s.indexOf('{', i);
  if (j < 0) return '';
  var depth = 0;
  for (var k = j; k < s.length; k++) {
    if (s[k] === '{') depth += 1;
    else if (s[k] === '}') { depth -= 1; if (!depth) return s.slice(i, k + 1); }
  }
  return '';
}

function countHits(text, needle) {
  return String(text || '').split(needle).length - 1;
}

/**
 * 判据 16 的取证面：把 `content.js` **剥掉注释**再交出去 —— 注释里写一句「气泡只印标题」
 * 喂不出真绿（同 `giveupSrcFrom`／`landingSrcFrom` 的规矩：抄的表会烂，探针要落在代码上）。
 * @returns {string} 剥完那一份；整份读不到交 ''（由调用方那一格单独说话）
 */
function bubbleSrcFrom(src) {
  var s = String(src || '');
  if (!s) return '';
  var mask = commentMask(s);
  var keep = '';
  for (var i = 0; i < s.length; i++) if (!mask[i]) keep += s[i];
  return keep;
}

/**
 * 核对。所有输入都可注入，好让 `--selftest` 逐格单独破一道闸。
 * @param {{rules:Array, progress:string[], nameTexts:string[], actions:string[],
 *          limits:Object, selfCheck:Object|null}} inp
 * @returns {{problems:string[], fatal:boolean, stats:Object}}
 */
function evaluate(inp) {
  var rules = inp.rules || [];
  var progress = inp.progress || [];
  var texts = inp.nameTexts || [];
  var actions = inp.actions || [];
  var limits = inp.limits || {};
  var problems = [];
  var statsFamily = 0;                         // 判据 10：这一族里"针立得住"的条数
  var statsLabels = 0;                         // 判据 11：按钮字样表读到的行数（unreadable / n/a 各占一格）
  var statsStudyRe = '';                       // 判据 11：学习页正则 mirror / drift / half / unreadable
  var statsPromise = '';                       // 判据 12：扫到几条"按钮能动手"的 advice（0 条 = none，不是通过）
  var statsQuote = '';                         // 判据 12：advice 里引号字样扫到几枚
  var statsNote = '';                          // 判据 12 的 note 面（批次 378）：卡片 note 里引号字样扫到几枚
  var statsGiveup = '';                        // 判据 13：落点维核了几型（none / unreadable / 数字各占一格）
  var statsLanding = '';                       // 判据 14：页面维核了几句指认页面的 advice
  var statsProse = '';                         // 判据 15：注释里数动作那一维（match / drift / missing / unreadable 各占一格）
  var statsBubble = '';                        // 判据 16：页面那一发承载维（silent / moved / no-source / unreadable 各占一格）
  var statsBubbleAdvice = '';                  // 判据 16：各段函数体里扫到的「advice」字样
  var statsBubbleLand = '';                    // 判据 16：各段函数体里扫到的落点（按钮／点击绑定／可点 CSS）
  var bubbleSpeak = 0;                         // 判据 16 的旁证：门槛以上、页面开得了口的型数
  var bubbleQuiet = 0;                         // 判据 16 的旁证：门槛以下、永远只在卡片的型数
  var statsCover = '';                         // 判据 17：出路覆盖维（covered / missing / doc-moved / doc-rewritten / doc-commented / doc-invisible / no-raw-face / no-anchor / no-rule / no-doc / unreadable 各占一格）
  var statsHint = '';                          // 判据 18：hint 出路维（false-way / rot / no-body / no-source / unreadable / covered / none 各占一格）
  var hintScopedN = 0;                         // 判据 18：点名的行退出射程之后剩下的行数（不许把 0 打印成通过）
  var hintOkN = 0;                             // 判据 18：里面真读那枚开关的函数体行数（正控用，别只报"没红"）
  var hintDenyN = 0;                           // 判据 18：点名开关但同句否认它管用的行数（#190 修完的形状）
  var hintDenyOkN = 0;                         // 判据 18：第三支核过的否认行 —— 出路那条路对 `configs.<键>` 确实 0 次命中
  var hintDenyBad = [];                        // 判据 18：散文说不需要、出路却在读它（#207 第三支要抓的那一发）
  var coverRowsN = 0;                          // 判据 17：这一维实际核了几枚出路（0 枚不许读成「都对得上」）
  var coverTypesN = 0;                         // 判据 17：这张表真覆盖到几型（分母是 `rules.length`，批次 391 现算不手抄）


  if (!rules.length) {
    return { problems: ['规则表读出来是空的 —— 守卫失效，判据没跑就不要打印通过'], fatal: true, stats: {} };
  }
  if (!actions.length && !rules.every(function (r) { return !r.action; })) {
    return { problems: ['弹窗那侧读不出任何动作 —— 这一格没验到，别说「动作全部接得上」'], fatal: true, stats: {} };
  }

  function emitted(n) {
    for (var i = 0; i < texts.length; i += 1) if (texts[i].indexOf(n) !== -1) return true;
    return false;
  }

  var owner = Object.create(null);
  rules.forEach(function (r) {
    var code = r.code || '(无名)';
    if (!r.needles || !r.needles.length) {
      problems.push(code + ': needles 是空的 —— 这一条永远不触发，写在表里只是让人误读成「有这条」');
    }
    (r.needles || []).forEach(function (n) {
      if (!emitted(n)) {
        problems.push(code + ': needle「' + n + '」在代码里从来没作为日志名发出去过 —— ' +
          '这一条规则一辈子不会命中，用户只会看到「这次没查出问题」。' +
          '正解是去 src/page/*.js、content.js、background.js 里 grep emitRuntimeLog( 或 submitWatchdogLog( 把真名抄回来，别改这把尺');
      }
      if (owner[n]) {
        problems.push('needle「' + n + '」同时属于 ' + owner[n] + ' 与 ' + code +
          ' —— 一条日志点亮两条规则，四条上限会被同一族挤满');
      } else owner[n] = code;
    });

    if (r.action) {
      if (actions.indexOf(r.action) < 0) {
        problems.push(code + ': action「' + r.action + '」弹窗的 petDiagAction 不认 —— ' +
          '卡片上会出一枚点了没反应的按钮（新动作要同时落进 popup/popup.js 的分支里）');
      }
    }
    if (!(r.severity >= 0 && r.severity <= 3) || Math.floor(r.severity) !== r.severity) {
      problems.push(code + ': severity「' + r.severity + '」不是 0..3 的整数 —— 界面按 sev0..sev3 上色，这一格没有样式');
    }
    if (!r.title || !r.advice) problems.push(code + ': title / advice 少了一格 —— 卡片只有半句话');
    if (r.title && limits.TITLE_MAX && r.title.length > limits.TITLE_MAX) {
      problems.push(code + ': title ' + r.title.length + ' 字，超上限 ' + limits.TITLE_MAX + ' —— 会被截成缺半截');
    }
    if (r.advice && limits.ADVICE_MAX && r.advice.length > limits.ADVICE_MAX) {
      problems.push(code + ': advice ' + r.advice.length + ' 字，超上限 ' + limits.ADVICE_MAX + ' —— 会被截成缺半截');
    }
  });

  progress.forEach(function (n) {
    if (!emitted(n)) {
      problems.push('PROGRESS_NEEDLES:「' + n + '」从来没作为日志名发出去过 —— ' +
        '「这段时间没看到推进」那条会把一直在推进的课也说成没推进');
    }
  });

  var deadActions = actions.filter(function (a) {
    return !rules.some(function (r) { return r.action === a; });
  });
  if (deadActions.length) {
    problems.push('弹窗认的动作 ' + deadActions.join(' / ') + ' 规则表里一条都没有 —— 白挂的按钮（改判据前先问谁在用）');
  }

  // ---- 判据 10（批次 343 / 队列 #139）：放弃／媒体隔离那一族必须立得住 ----
  // 「她好像没有任何用」的成因有三层，这一族逐条量：针**不存在** / 针存在但**命中不了** /
  // 命中了但 severity 低于门槛，她在 content.js 那道 `DOCTOR_MIN_SEVERITY` 门前闭嘴。
  // 三样各占一格，谁坏了谁说话。
  var family = inp.family;
  if (!Array.isArray(family) || !family.length) {
    problems.push('放弃／媒体隔离那一族的名单读不出来（' + (family ? '名单是空的' : 'GIVEUP_FAMILY 缺席') +
      '）—— 这一维压根没验到，别说「一族都有针」');
  } else {
    var speakAt = inp.minSpeak;
    // ⚠️ **必须先看类型**：`null >= 0` 与 `null <= 3` 都成立（null 被强转成 0），
    //    光写范围判断的话"门槛读不出"会塌成"门槛是 0"，那一格永远不响 —— AGENTS §2 #12 那一族。
    if (typeof speakAt !== 'number' || !isFinite(speakAt) || speakAt < 0 || speakAt > 3) {
      problems.push('说话门槛 DOCTOR_MIN_SEVERITY 读不出来（拿到的是 ' + JSON.stringify(speakAt) +
        '）—— 门槛不知道是多少时，判不了「这一条她会不会开口」，别把这一格当成通过');
    } else {
      var uncovered = 0;
      family.forEach(function (n) {
        if (!emitted(n)) {
          problems.push('GIVEUP_FAMILY:「' + n + '」在代码里从来没作为日志名发出去过 —— 这一族的名单自己过期了，' +
            '去 src/page/*.js 里 grep emitRuntimeLog( 把真名抄回来');
          return;                                   // 名字都不存在，再报"没针住"是同一件事说两遍
        }
        var hits = rules.filter(function (r) {
          return (r.needles || []).some(function (k) { return n.indexOf(k) !== -1; });
        });
        if (!hits.length) {
          problems.push('GIVEUP_FAMILY:「' + n + '」真发得出来却没有任何规则的针命中它 —— ' +
            '用户看到的还是「这次没查出问题」；正解是给这一族补一条规则，别放宽这把尺');
          uncovered++;
          return;
        }
        var top = hits.reduce(function (a, r) { return (r.severity > a.severity ? r : a); }, hits[0]);
        if (!(top.severity >= speakAt)) {
          problems.push('GIVEUP_FAMILY:「' + n + '」只有 ' + top.code + '（severity ' + top.severity +
            '）命中，低于说话门槛 ' + speakAt + ' —— 针立了她也一个字都不会说');
          uncovered++;
        }
      });
      statsFamily = family.length - uncovered;
    }
  }

  // ---- 判据 11（批次 375 / 沙盒局 B）：按钮那一侧的三样接线 ----
  // 沙盒实测的形状不是报错，是**点了没反应 + 回执写「动作已交出去」**：
  //   ① 卡片字样走写死的二元三元式 → 规则表出现第三种 action 时画成「去设置里补」，白挂一枚；
  //   ② 「重载这一页」的落点写在弹窗里（`query({active:true,currentWindow:true})`）→
  //      在宠物那台窗口挑中的是 `chrome-extension://…/popup/popup.html` 自己那一枚；
  //   ③ 落点用的那条学习页正则与后台判定用的是同一件事，各写一份迟早漂。
  // 三样都在**界面上**，判断层的 selfCheck 全绿也管不到，所以这一维常驻在这把尺里。
  var actSet = [];
  rules.forEach(function (r) { if (r.action && actSet.indexOf(r.action) < 0) actSet.push(r.action); });
  var labels = inp.labels;
  if (!actSet.length) {
    statsLabels = 'n/a';
  } else if (!Array.isArray(labels)) {
    problems.push('pet.js 的按钮字样表 DIAG_ACTION_LABEL 读不出来（改名或整块删了？）—— ' +
      '规则表有 ' + actSet.length + ' 型动作而字样表核不到，这一格是「没验到」，不许打印「按钮都对得上」');
    statsLabels = 'unreadable';
  } else {
    statsLabels = labels.length;
    var labelMiss = actSet.filter(function (a) { return labels.indexOf(a) < 0; });
    var labelExtra = labels.filter(function (a) { return actSet.indexOf(a) < 0; });
    if (labelMiss.length) {
      problems.push('规则表里的动作 ' + labelMiss.join(' / ') + ' 在 pet.js 的字样表里没有那一行 —— ' +
        '卡片现在画不出按钮（旧写法更糟：第三种 action 会被二元三元式画成「去设置里补」，点了什么都不做）');
    }
    if (labelExtra.length) {
      problems.push('pet.js 字样表里的 ' + labelExtra.join(' / ') + ' 规则表一条都没用 —— 白登记的字样（先问谁在用再删）');
    }
  }
  var rePair = inp.studyRe || {};
  if (!rePair.diag && !rePair.back) {
    problems.push('学习页正则两处都读不出来（libs/diagnose.js 的 REMEDY_STUDY_RE / background.js 的 STUDY_URL_RE）—— ' +
      '按钮落点认的是哪一类页面这一格没验到');
    statsStudyRe = 'unreadable';
  } else if (!rePair.diag || !rePair.back) {
    problems.push('学习页正则只读到一处（判断层 ' + (rePair.diag ? '在' : '没') + '、后台 ' +
      (rePair.back ? '在' : '没') + '）—— 另一处被改名或删掉时，「按钮挑中的页面」与「后台认的学习页」' +
      '是不是同一件事没法对，这一格算没验到');
    statsStudyRe = 'half';
  } else if (rePair.diag.source !== rePair.back.source || rePair.diag.flags !== rePair.back.flags) {
    problems.push('学习页正则两处漂了：判断层 /' + rePair.diag.source + '/' + rePair.diag.flags +
      ' 对后台 /' + rePair.back.source + '/' + rePair.back.flags +
      ' —— 「重载这一页」挑中的页面和后台认的学习页不是同一批（AGENTS §2 #18：同一件事多个来源要先收敛成一种写法）');
    statsStudyRe = 'drift';
  } else {
    statsStudyRe = 'mirror';
  }

  // ---- 判据 12（批次 377 / 队列 #182 用户裁①「改文案，只说做得到的一步」）----
  // 现场形状：卡片写「重新加载扩展，再按 F5」，而它下面那枚按钮真源只做 `chrome.tabs.reload(学习页)`。
  // 用户照着那句话去 edge://extensions 重载一遍，页面里那一份还是旧的 —— 这不是"没说清"，
  // 是指了一条按钮走不通的路。所以两支各占一格：
  //   ① 承诺维：这一型按钮做不到的那一步，同句必须写明它得手动做；
  //   ② 字样维：advice 用书名号引的那个东西，盘上得真找得到（引错名字等于让用户在界面上瞎摸）。
  // 一条都没扫到不许塌进「都对得上」，各打印 none（AGENTS §5 批次 315 那条自指空尺）。
  var promiseBad = [];
  var promiseChecked = 0;
  var quoteNames = {};                          // 「字样」→ [引用它的出处]，同名全书只报一次
  var quoteTotal = 0;
  var uiBlind = false;                          // 字样落点读不出：几支共用一声，不许报几遍
  /** 收一枚句子里被「」引起来的界面字样。`from` 是红话里要点名的出处（规则 code 或 `note`）。 */
  function collectQuoted(text, from, bucket) {
    (String(text).match(QUOTED_RE) || []).forEach(function (name) {
      var bare = name.slice(1, -1);
      if (QUOTED_UI_EXEMPT[bare]) return;
      if (bucket) bucket[name] = true;
      if (!quoteNames[name]) { quoteNames[name] = []; quoteTotal++; }
      if (quoteNames[name].indexOf(from) < 0) quoteNames[name].push(from);
    });
  }
  rules.forEach(function (r) {
    var adv = (r && r.advice) ? String(r.advice) : '';
    var ban = (r && r.action && adv) ? PROMISE_BAN[r.action] : null;
    if (ban) {
      promiseChecked++;
      if (ban.re.test(adv) && !MANUAL_MARK.test(adv)) {
        promiseBad.push((r.code || '?') + ':「' + adv + '」—— ' + ban.does + '，做不到的是' + ban.wants +
          '；要留这一句就得同句写明它是手动做的（' + MANUAL_HINT + '）');
      }
    }
    if (adv) collectQuoted(adv, r.code || '?', null);
  });
  // note 那一面：`Array` = 真取到了（空表也成立，打印 none）；`null` = 取不出来 → 单独说话，不许当"没有假字样"。
  var noteArr = Array.isArray(inp.notes) ? inp.notes : null;
  var noteQuoted = {};
  if (!noteArr) {
    problems.push('卡片 note 那一发取不出来（popup/popup.js 的 `petDiagAction` 改名或整块删了？）—— ' +
      'note 引的界面字样存不存在这一维压根没验到，不许打印「都对得上」');
    statsNote = 'unreadable';
  } else {
    noteArr.forEach(function (t) { collectQuoted(t, 'note', noteQuoted); });
    var nk = Object.keys(noteQuoted);
    statsNote = nk.length ? String(nk.length) : 'none';
  }
  var quoteBad = [];
  if (quoteTotal) {
    if (!inp.uiText) {
      uiBlind = true;
      problems.push('界面字样三份都读不出来（popup/popup.html + popup/pet.js + docs/manual.html）—— ' +
        'advice 与卡片 note 引的界面字样存不存在这一维压根没验到，不许打印「都对得上」');
    } else {
      Object.keys(quoteNames).forEach(function (name) {
        // 比**裸字样**而不是连书名号一起比：手册写 `<b>效率模式</b>` 而卡片写「效率模式」，
        // 那是排版差异不是引错名字；这一维只挡"盘上压根没这个东西"。
        if (inp.uiText.indexOf(name.slice(1, -1)) < 0) {
          quoteBad.push(name + '（' + quoteNames[name].join(' / ') + ' 在引它）');
        }
      });
      if (quoteBad.length) {
        problems.push('有 ' + quoteBad.length + ' 枚界面字样在盘上扫不到 —— 用户会对着按钮瞎找：' +
          quoteBad.join(' ／ ') + '（真名去那三份里 grep 回来；确实是站外字样才进 QUOTED_UI_EXEMPT，逐条留名）');
      }
    }
  }
  if (promiseBad.length) {
    problems.push('有 ' + promiseBad.length + ' 条 advice 承诺了按钮做不到的那一步（#182 裁①口径：只说做得到的一步，' +
      '做不到那一步要同句写明它是手动做的）：' + promiseBad.join(' ／ '));
  }
  statsPromise = promiseChecked ? String(promiseChecked) : 'none';
  statsQuote = uiBlind ? 'unreadable' : (quoteTotal ? String(quoteTotal) : 'none');

  // ---- 判据 13（批次 379 / 队列 #184）：按钮的作用域够不够得着它抱怨的那份账 ----
  // 只判「这一型挂着 reload 按钮，且它的名单在这张表里有出处」的格。
  // action 漂走（不给按钮／换动作）时这一型**自动退出射程** —— 那是 #184 三条出路里合法的一条，
  // 不许当 bug 报；但射程缩了要在读数里看得见（`none` 那一格专门钉它，别压成"都对得上"）。
  var proofRows = Array.isArray(inp.giveupProof) ? inp.giveupProof : GIVEUP_STORE_PROOF;
  var giveupSrcOk = inp.giveupSrc && typeof inp.giveupSrc === 'object';
  var giveupScoped = 0;
  var giveupBad = [];
  var giveupRot = [];
  if (!proofRows.length) {
    problems.push('落点维那张表是空的 —— 「挂着的按钮治不治得了这一型」这一维压根没验到，不许打印「都对得上」' +
      '（要撤掉这一维就连判据 13 与对照格一起撤，别留一把没有行的尺）');
    statsGiveup = 'unreadable';
  } else if (!giveupSrcOk) {
    problems.push('落点维读不到切片源码（`src/page/*.js` 一份都没扫回来？）—— 表里那几条出处一条都没核，' +
      '这一维压根没验到，不许打印「都对得上」');
    statsGiveup = 'unreadable';
  } else {
    proofRows.forEach(function (row) {
      var blob = inp.giveupSrc[row.where];
      if (typeof blob !== 'string') { giveupRot.push(row.code + '（' + row.where + ' 整份读不到）'); return; }
      if (blob.indexOf(row.probe) < 0) {
        giveupRot.push(row.code + '（在 ' + row.where + ' 里扫不到「' + row.probe + '」）');
      }
    });
    if (giveupRot.length) {
      problems.push('落点维有 ' + giveupRot.length + ' 行抄的表对不上盘 —— 那份名单的落点被搬走或改名了，' +
        '这一维按旧表判等于没判：' + giveupRot.join(' ／ ') +
        '（去那些文件里 grep 回真落点；确实换了地方就同步改这张表，⛔ 不许把探针放宽成扫得到）');
      statsGiveup = 'unreadable';
    } else {
      rules.forEach(function (r) {
        if (!r || !r.code) return;
        var row = null;
        proofRows.forEach(function (x) { if (x.code === r.code) row = x; });
        if (!row) return;
        if (r.action !== 'reload') return;
        giveupScoped++;
        var adv = String(r.advice || '');
        var kept = GIVEUP_KEPT_SAYS.test(adv);
        var clears = !kept && GIVEUP_CLEAR_SAYS.test(adv);
        var tag = (r.code || '?') + ':「' + adv + '」';
        if (row.kind === 'disk' && clears) {
          giveupBad.push(tag + ' —— advice 在承诺"重载就清掉"，可' + row.says +
            '（出处 ' + row.where + '）；按完还是同一条，这一句是假出路');
        } else if (row.kind === 'disk' && !kept) {
          giveupBad.push(tag + ' —— 这一型挂着「重载这一页」按钮，而' + row.says +
            '（出处 ' + row.where + '），advice 却一个字没讲"重载不清它"；用户只会当成按钮没按响（#184 口径）');
        } else if (row.kind === 'memory' && kept) {
          giveupBad.push(tag + ' —— 这一型的表只在内存里，重载真能放行（出处 ' + row.where + '），' +
            'advice 却说重载清不掉：把做得到的那一步说成做不到，用户白去开 F12');
        }
      });
      if (giveupBad.length) {
        problems.push('有 ' + giveupBad.length + ' 型按钮的落点对不上它抱怨的那份账（#184 口径：同一族里一份在盘一份在内存，' +
          '同一枚按钮不可能两边都治）：' + giveupBad.join(' ／ '));
      }
      statsGiveup = giveupScoped ? String(giveupScoped) : 'none';
    }
  }

  // ---- 判据 14（批次 380 / 队列 #186）：话里指的那一页，是不是账真正住的那一枚 ----
  // 只判「这句话确实指认了一枚页面」的 advice（`ask`／`denyThis` 任一命中）；没指认的不占射程，
  // 一条都没指认时印 `none` 而不是「都对得上」（AGENTS §5 批次 315：判据自指 = 永远绿的空尺）。
  var landingRows = Array.isArray(inp.landingProof) ? inp.landingProof : PAGE_LANDING_PROOF;
  var landingSrcOk = inp.landingSrc && typeof inp.landingSrc === 'object';
  var landingScoped = 0;
  var landingBad = [];
  var landingRot = [];
  if (!landingRows.length) {
    problems.push('页面维那张表是空的 —— 「这句话指对了页面没有」这一维压根没验到，不许打印「都对得上」' +
      '（要撤掉这一维就连判据 14 与对照格一起撤，别留一把没有行的尺）');
    statsLanding = 'unreadable';
  } else if (!landingSrcOk) {
    problems.push('页面维读不到源码（`background.js`／`src/page/*.js`／`popup/popup.js` 一份都没扫回来？）—— ' +
      '表里那几条出处一条都没核，这一维压根没验到，不许打印「都对得上」');
    statsLanding = 'unreadable';
  } else {
    landingRows.forEach(function (row) {
      var seen = {};
      var where = (row.probes || []).reduce(function (acc, p) {
        if (p && p.where && !seen[p.where]) { seen[p.where] = 1; acc.push(p.where); }
        return acc;
      }, []).join(' + ');
      (row.probes || []).forEach(function (p) {
        var blob = inp.landingSrc[p.where];
        if (typeof blob !== 'string') { landingRot.push(row.code + '（' + p.where + ' 整份读不到）'); return; }
        if (blob.indexOf(p.probe) < 0) {
          landingRot.push(row.code + '（在 ' + p.where + ' 里扫不到「' + p.probe + '」）');
        }
      });
      row._where = where;
    });
    if (landingRot.length) {
      problems.push('页面维有 ' + landingRot.length + ' 条探针扫不到盘上的字 —— 那个落点被搬走或改名了，' +
        '这一维按旧表判等于没判：' + landingRot.join(' ／ ') +
        '（去那些文件里 grep 回真落点；确实换了地方就同步改这张表，⛔ 不许把探针放宽成扫得到）');
      statsLanding = 'unreadable';
    } else {
      rules.forEach(function (r) {
        if (!r || !r.code) return;
        var row = null;
        landingRows.forEach(function (x) { if (x.code === r.code) row = x; });
        if (!row) return;
        var adv = String(r.advice || '');
        var askRe = row.ask || LANDING_ASK_HOME;
        var denyRe = row.denies || LANDING_DENIED_HOME;
        var reRe = row.retrigger || LANDING_RETRIGGER;
        var denyThisRe = row.denyThis || LANDING_DENY_THIS;
        var tag = (r.code || '?') + ':「' + adv + '」';
        if (row.kind === 'tab-read') {
          if (!denyThisRe.test(adv)) return;
          landingScoped++;
          landingBad.push(tag + ' —— ' + row.says + '（出处 ' + row._where + '），话里却说重载它没用：' +
            '把做得到的那一步说成做不到，用户白去开 F12');
          return;
        }
        if (!askRe.test(adv)) return;
        landingScoped++;
        if (!denyRe.test(adv)) {
          landingBad.push(tag + ' —— 指认了刷新那一页，可' + row.says + '（出处 ' + row._where + '）；' +
            '照那句话做完看到的还是同一条（#186 口径：落点要由账住在哪指认，不许由型号名字里的页面指认）');
        } else if (!reRe.test(adv)) {
          landingBad.push(tag + ' —— 只否了旧落点，没点出真正会重新触发的那一发：' + row.says +
            '（出处 ' + row._where + '）；用户听完只知道"那条路不对"，不知道走哪条');
        }
      });
      if (landingBad.length) {
        problems.push('有 ' + landingBad.length + ' 条 advice 指的页面喂不到它抱怨的那份账（#186 口径）：' +
          landingBad.join(' ／ '));
      }
      statsLanding = landingScoped ? String(landingScoped) : 'none';
    }
  }

  // ---- 判据 15（批次 381 / 队列 #187）：注释里数出来的动作个数 == 表里真读到的型数 ----
  // 三种"读不出"分开钉：源码整份拿不到 / 锚句改了措辞 / 锚句在但数词认不出 —— 合成一格
  // 就分不开"文件被删"和"这句话被改写"，而这两件事的处置方向相反（AGENTS §2 #12）。
  var proseSrc = inp.actionProse;
  if (!actSet.length) {
    // 一型按钮都没挂时这句话没有对象可数；"表里没动作而弹窗还认着"那一族由判据 5 的「白挂的按钮」说话。
    statsProse = 'n/a';
  } else if (proseSrc === undefined || proseSrc === null) {
    problems.push('判据 15 读不到 `libs/diagnose.js` 的源码（文件被改名或删除？）—— ' +
      '「注释里数了几个动作」这一维压根没验到，不许打印「散文与表对得上」');
    statsProse = 'no-source';
  } else {
    var proseLine = String(proseSrc).match(ACTION_PROSE_LINE);
    if (!proseLine) {
      problems.push('`libs/diagnose.js` 里扫不到 `action` 那行讲"其余…"的注释了（被删掉或改了措辞？）—— ' +
        '这一维没有对象可核，不许把"没扫到"打印成通过（判据 15 的锚句：`action：… 其余…`）');
      statsProse = 'missing';
    } else {
      var proseNum = proseLine[0].match(ACTION_PROSE_NUM);
      var proseCount = proseNum ? cnToArabic(proseNum[1]) : '';
      if (!proseCount) {
        problems.push('锚句找到了却读不出里面的数词：「' + proseLine[0].trim() + '」—— ' +
          '数词只认中文一…十／两与阿拉伯数字，别让它塌进「对得上」也不许猜一个数（判据 15）');
        statsProse = 'unreadable';
      } else if (Number(proseCount) !== actSet.length) {
        problems.push('注释说 action「其余' + proseNum[1] + proseNum[2] + '」＝' + proseCount +
          ' 型，可规则表里真读到的只有 ' + actSet.length + ' 型（' + (actSet.join(' / ') || '一型都没有') +
          '）—— 数的是**表里的值**不是拍脑袋（#187：`aeca5ed` 写下这句时盘上也是两型，从没对过）');
        statsProse = 'drift';
      } else {
        statsProse = 'match';
      }
    }
  }

  // ---- 判据 16（批次 382 / 队列 #188）：页面那一侧那一发到底承载了什么 ----
  // 三种"读不出"分开钉：content.js 整份拿不到 / 探针扫不到（措辞改了或那一发搬走了）/
  // 函数体取不出（改名或删除）—— 合成一格就分不开"文件被删"和"行为被改了"，处置方向相反（AGENTS §2 #12）。
  var bubbleRows = Array.isArray(inp.bubbleProof) ? inp.bubbleProof : PAGE_SPEAK_PROOF;
  var bubbleSrcOk = typeof inp.bubbleSrc === 'string' && inp.bubbleSrc.length > 0;
  if (!bubbleRows.length) {
    problems.push('页面承载维那张表是空的 —— 「学习页那一发印了什么、挂没挂落点」这一维压根没验到，' +
      '不许打印「页面维都对得上」（要撤掉这一维就连判据 16 与对照格一起撤，别留一把没有行的尺）');
    statsBubble = 'unreadable';
  } else if (!bubbleSrcOk) {
    problems.push('判据 16 读不到 `content.js`（文件被改名或删除？）—— 页面那一发没有对象可核，' +
      '不许把"读不到"打印成「页面侧本来就没话说」');
    statsBubble = 'no-source';
  } else {
    var bubbleMiss = [];
    bubbleRows.forEach(function (row) {
      if (!row || !row.probe) { bubbleMiss.push((row && row.key) || '?（表里这一行没有探针）'); return; }
      if (inp.bubbleSrc.indexOf(row.probe) < 0) bubbleMiss.push(row.key + '「' + row.probe + '」');
    });
    var bodyMiss = [];
    var bodies = BUBBLE_BODIES.map(function (b) {
      var body = bubbleBodyOf(inp.bubbleSrc, b.marker);
      if (!body) bodyMiss.push(b.name);
      return { name: b.name, body: body };
    });
    if (bubbleMiss.length || bodyMiss.length) {
      var why = [];
      if (bodyMiss.length) why.push('函数体取不出：' + bodyMiss.join(' / ') + '（改名或整发删了）');
      if (bubbleMiss.length) why.push('探针扫不到：' + bubbleMiss.join(' ／ '));
      problems.push('页面承载维有 ' + (bubbleMiss.length + bodyMiss.length) + ' 处对不上盘上的字 —— ' +
        why.join('；') + '。这一维按旧表判等于没判：' +
        '去 content.js 里 grep 回真落点；确实改了行为就同步搬台账（手册那一段、板上 #188、#193），' +
        '⛔ 不许把探针放宽成扫得到');
      statsBubble = 'unreadable';
    } else {
      var adviceIn = [];
      var landIn = [];
      bodies.forEach(function (b) {
        if (countHits(b.body, 'advice')) adviceIn.push(b.name + '×' + countHits(b.body, 'advice'));
        BUBBLE_LANDING_PROBE.forEach(function (p) {
          if (countHits(b.body, p)) landIn.push(b.name + ' 里的「' + p + '」×' + countHits(b.body, p));
        });
      });
      if (adviceIn.length) {
        problems.push('页面那一发开始把建议印进气泡了（' + adviceIn.join(' / ') + '）—— 这正是 #188 那道' +
          '方向裁决要裁的事：落地了就把这一维的账与手册里「在学习页上轻声说一句」那一句一起搬（号现读 `grep -n "轻声说一句" docs/manual.html`），别只改行为留下尺上的旧形状');
      }
      if (landIn.length) {
        problems.push('页面那一发开始挂落点了（' + landIn.join(' / ') + '）—— 盘上原先量到的是那几段函数体' +
          '零枚按钮、零次点击绑定，气泡 CSS 还是 `pointer-events:none`；加了落点就是 #188 裁了"页面侧也给按钮"，' +
          '台账与手册要跟着走');
      }
      if (typeof inp.minSpeak === 'number') {
        rules.forEach(function (r) {
          if (Number(r.severity) >= inp.minSpeak) bubbleSpeak += 1; else bubbleQuiet += 1;
        });
      }
      statsBubble = adviceIn.length || landIn.length ? 'moved' : 'silent';
      statsBubbleAdvice = adviceIn.length ? adviceIn.join('/') : '0';
      statsBubbleLand = landIn.length ? landIn.join('/') : '0';
    }
  }

  // ---- 判据 17（批次 383 / 队列 #189）：手册教过的出路，医生那句建议要一条条写全 ----
  // 三种「没法核」分开钉：那张表被清空 / 手册整份读不到 / 规则表里那一型没了 ——
  // 合成一格就把「表被删」「文档搬走」「规则改名」这三件处置方向相反的事读成同一句红话（AGENTS §2 #12）。
  var coverIn = (inp.coverProof === undefined) ? REMEDY_COVER : inp.coverProof;
  var coverOff = !!(coverIn && coverIn.off === true);
  var coverRows = Array.isArray(coverIn) ? coverIn : [];
  coverRowsN = coverOff ? 0 : coverRows.length;
  // 射程分母**与判定无关**：它回答的是「这张表点名了几型」，不是「这几型核过了没有」——
  // 放在判定里算，手册一读不到就印成 0 型，把「读不出」偷偷写成了「没覆盖」（§2 #12）。
  // 表里点名的型在规则表里没了，由 `no-rule` 那一格单独喊，不靠这个数说话。
  var coverScope = Object.create(null);
  coverRows.forEach(function (row) {
    var c = String((row && row.code) || '');
    if (c) coverScope[c] = 1;
  });
  coverTypesN = Object.keys(coverScope).length;
  var manText = (typeof inp.manualText === 'string') ? inp.manualText : '';
  var manRaw = (typeof inp.manualTextRaw === 'string') ? inp.manualTextRaw : null;
  if (coverOff) {
    statsCover = 'not-covered';
  } else if (!coverRows.length) {
    problems.push('出路覆盖那张表是空的 —— 「医生给不给全手册教过的出路」这一维压根没验到，' +
      '不许打印「出路都对得上」（要撤掉这一维就连判据 17 与对照格一起撤，别留一把没有行的尺）');
    statsCover = 'unreadable';
  } else if (!manText.length) {
    if (manRaw && manRaw.length) {
      problems.push('判据 17 的手册对照面**剥完注释剩 0 字**，而原文有 ' + manRaw.length + ' 字 —— ' +
        '整页出路都写在 `<!-- -->`／`<style>` 块注释里，纸面上一个字都看不见。这一格的处置是**把正文交回来**，' +
        '与 `no-doc`（文件被改名或删除）方向相反，不许共格');
      statsCover = 'doc-invisible';
    } else {
      problems.push('判据 17 读不到 `docs/manual.html`（文件被改名或删除？）—— 出路没有对照面，' +
        '不许把"手册读不到"打印成「手册没教，所以 advice 不用写」');
      statsCover = 'no-doc';
    }
  } else if (manRaw === null) {
    problems.push('判据 17 只交回剥注释那一份、**原文面没交**（`manualTextRaw` 不是字符串）—— ' +
        '"这句是写在正文里还是写在注释里"从此无从分辨，这一维退化回只核逐字在场，正是 #216 登记的那张脸。' +
        '补法只有把 `realInput()` 那一行接回两份面（号现读 `grep -n "function manualFace" tools/audit-diagnose-needles.js`）');
    statsCover = 'no-raw-face';
  } else {
    var coverNoRule = [];
    var coverDoc = [];
    var coverMiss = [];
    var coverNoAnchor = [];
    var coverRewritten = [];
    var coverCommented = [];
    coverRows.forEach(function (row) {
      var code = String((row && row.code) || '');
      var phrase = String((row && row.remedy) || '');
      var line = String((row && row.manualLine) || '');
      if (!code || !phrase) { coverMiss.push((code || '?') + '（表里这一行没有 code／remedy）'); return; }
      var hit = rules.filter(function (r) { return String(r.code) === code; });
      if (!hit.length) { coverNoRule.push(code + '「' + phrase + '」'); return; }
      // 锚栏被抹掉 = 这一行从此只对 advice 与 remedy 说话，「手册那一句还在不在」再也没人核。
      // 单独占一格而不是并进 doc-moved：那格的处置是"把手册那句搬回来"，这格的处置是"把表里那栏补回来"。
      if (!line) { coverNoAnchor.push(code + '「' + phrase + '」（这一行没写 `manualLine`）'); return; }
      if (manText.indexOf(phrase) < 0) {
        // 原文面扫得到、剥面扫不到 ⇒ 这句活在注释里：用户看不见，而 advice 却照着它写（#216 那一形）
        if (manRaw.indexOf(phrase) >= 0) coverCommented.push(code + '「' + phrase + '」');
        else coverDoc.push(code + '「' + phrase + '」');
      } else if (manText.indexOf(line) < 0) {
        if (manRaw.indexOf(line) >= 0) {
          coverCommented.push(code + '「' + phrase + '」所在的整句「' + line.slice(0, 24) + '…」');
        } else {
          coverRewritten.push(code + '「' + phrase + '」的原句「' + line.slice(0, 24) + '…」');
        }
      }
      if (!hit.some(function (r) { return String(r.advice || '').indexOf(phrase) >= 0; })) {
        coverMiss.push(code + '「' + phrase + '」（该型 advice 现 ' + String(hit[0].advice || '').length + ' 字）');
      }
    });
    if (coverNoRule.length) {
      problems.push('出路覆盖维点名的那一型在规则表里找不到（' + coverNoRule.join(' ／ ') + '）—— 规则改了名或整条删了，' +
        '这一维就没有对象可核：把表里那一行一起搬，或回 `libs/diagnose.js` 里 grep 真 code 补上。' +
        '⛔ 不许把表清空来让它绿（清空红在上面那一格）');
      statsCover = 'no-rule';
    } else if (coverNoAnchor.length) {
      problems.push('出路覆盖那张表有 ' + coverNoAnchor.length + ' 行没写 `manualLine`（' + coverNoAnchor.join(' ／ ') +
        '）—— 手册那一整句没人核了，"覆盖"这一维塌回只剩短语。补法只有把盘上那句原话逐字填回去' +
        '（号现读 `grep -n "到上限了日志会直说" docs/manual.html`）；⛔ 不许顺手把整维关掉来让它绿');
      statsCover = 'no-anchor';
    } else if (coverCommented.length) {
      problems.push('出路覆盖维有 ' + coverCommented.length + ' 枚字样**只活在 `docs/manual.html` 的注释里**（' +
        coverCommented.join(' ／ ') + '）—— 原文面逐字扫得到，剥掉 `<!-- -->` 与 `<style>` 块注释那一面扫不到，' +
        '也就是**打印出来用户看不见这一句**，而该型 advice 却照着它写"手册教过"。' +
        '处置只有把那句从注释搬进正文（或按盘上真正可见的那句改表里这一行）；' +
        '⛔ 不许删掉注释来让它绿（那些注释是下一轮改手册的人读的依据），也不许把字样改成注释外现成的另一句');
      statsCover = 'doc-commented';
    } else if (coverDoc.length) {
      problems.push('出路覆盖维有 ' + coverDoc.length + ' 枚出路在 `docs/manual.html` 里逐字扫不到（' + coverDoc.join(' ／ ') +
        '）—— 手册那一句被改写或搬走了。这一维钉的是「手册教的那条字样 == advice 里那条」，' +
        '任一边动了都要把另一边与表里这一行一起搬（号现读 `grep -n "关掉再打开刷课" docs/manual.html`）');
      statsCover = 'doc-moved';
    } else if (coverRewritten.length) {
      problems.push('出路短语在手册里还扫得到，可它所在的那一整句已被改写（' + coverRewritten.join(' ／ ') +
        '）—— 短语漂在别的句子里也算"对得上"，这一维要的是那句上下文还在。' +
        '`manualLine` 与 `remedy` 是两把不同的钉子：改写整句只红这一格，红 `doc-moved` 的那格看不见它');
      statsCover = 'doc-rewritten';
    } else if (coverMiss.length) {
      problems.push('医生那句 advice 漏了手册教过的出路（' + coverMiss.join(' ／ ') + '）—— 队列 #189 登记的就是这一族：' +
        '手册写着「' + REMEDY_MANUAL_LINE + '」，卡片却只给到前两条。' +
        '补法只有同行替换（超 `ADVICE_MAX` 这把尺自己会点名，截了就缺半截）；' +
        '⛔ 不许把表里那一行删掉、也不许把字样改成 advice 里现成那句来让它绿');
      statsCover = 'missing';
    } else {
      statsCover = 'covered';
    }
  }

  // ---- 判据 18（批次 384 / 队列 #190）：日志那句 hint 指的路，真放行得了这一本账吗 ----
  // 「表被清空」「两份取证面都缺」「抄的 needle 扫不到」「函数体取不出」四种读不出各占一格 ——
  // 它们处置方向不同（撤维 / 文件改名 / 文案被搬 / 方法被改名），合成一格就只剩一句"红"（§2 #12）。
  var hintRows = Array.isArray(inp.hintProof) ? inp.hintProof : HINT_RELEASE_PROOF;
  var hintFace = (inp.hintSrc && typeof inp.hintSrc === 'object') ? inp.hintSrc : null;
  var hintRaw = (inp.hintRawSrc && typeof inp.hintRawSrc === 'object') ? inp.hintRawSrc : null;
  if (!hintRows.length) {
    problems.push('hint 出路维那张表是空的 —— 「那句提示指的路放不放得了行」这一维压根没验到，' +
      '不许打印「出路都对得上」（要撤掉这一维就连判据 18 与对照格一起撤，别留一把没有行的尺）');
    statsHint = 'unreadable';
  } else if (!hintFace || !hintRaw) {
    problems.push('判据 18 读不到取证面（剥注释与未剥两份至少有一份压根没交回来）—— 表里那几句提示一条都没核，' +
      '这一维压根没验到，不许打印「都对得上」');
    statsHint = 'no-source';
  } else {
    var hintRot = [];
    var hintBody = [];
    var hintBad = [];
    hintRows.forEach(function (row) {
      var key = String((row && row.key) || '?');
      var rawFace = !!(row && row.raw === true);
      var where = String((row && row.where) || '');
      var tag = key + '（' + where + ' 的' + (rawFace ? '未剥注释' : '剥注释') + '那一面）';
      var blob = rawFace ? hintRaw[where] : hintFace[where];
      if (typeof blob !== 'string') { hintRot.push(tag + ' 整份读不到'); return; }
      var needle = String((row && row.needle) || '');
      if (!needle) { hintRot.push(key + '（表里这一行没有 needle）'); return; }
      if (blob.indexOf(needle) < 0) { hintRot.push(tag + ' 逐字扫不到「' + needle + '」'); return; }
      var names = String((row && row.names) || '');
      // 这句话不再点名那枚开关 → 退出射程。#190 修完就是这一形状，不许因此把整维读成"核过且没问题"。
      if (!names || needle.indexOf(names) < 0) return;
      // 第三支（批次 404 / 队列 #207 裁 B）：散文否认它管用 ⇒ 不再"信一句就放行"，改成**核那条路真不读它**。
      // 老那一版这里直接 `return`，于是「弹窗那句是真话」与「弹窗改成假承诺」两发报同一句红、而「那条路
      // 真开始读这枚开关」却一个字都不红 —— 恒红尺与恒绿尺在同一格里住着。
      var deniedRow = hintDenies(needle, names);
      if (deniedRow) hintDenyN++; else hintScopedN++;
      var pathBlob = '';
      var miss = [];
      ((row && row.path) || []).forEach(function (p) {
        var file = String((p && p.file) || '');
        var code = hintFace[file];
        if (typeof code !== 'string') { hintRot.push(key + '（出路那一头的 ' + file + ' 整份读不到）'); return; }
        if (!p || !p.marker) { pathBlob += code; return; }
        var body = bubbleBodyOf(code, p.marker);
        if (!body) { miss.push(file + ' 里的 ' + p.marker); return; }
        pathBlob += body;
      });
      if (miss.length) { hintBody.push(key + '：' + miss.join(' / ')); return; }
      var ck = String((row && row.configKey) || '');
      if (!ck) { hintRot.push(key + '（表里这一行没有 configKey）'); return; }
      var reads = countHits(pathBlob, 'configs.' + ck);
      if (deniedRow) {
        if (reads) {
          hintDenyBad.push(tag + ' 散文说不用开「' + names + '」—— ' + (row.says || '') + '，可这条路对 `configs.' +
            ck + '` 逐字命中 ' + reads + ' 次；话与代码已经分家：用户照那句省下来的开关其实是这条路要的（#207 第三支）');
        } else {
          hintDenyOkN++;
        }
        return;
      }
      if (!reads) {
        hintBad.push(tag + ' 点名「' + names + '」—— ' + (row.says || '') + '，可这条路对 `configs.' + ck +
          '` 逐字命中 0 次；用户照做完看到的还是同一条（#190 口径：出路要由"这条记录真被谁放行"指认，' +
          '不许由开关名字里的"重学"指认）');
      } else {
        hintOkN++;
      }
    });
    if (hintRot.length) {
      problems.push('hint 出路维有 ' + hintRot.length + ' 行抄的表对不上盘 —— 那句提示被改写、搬走或换了文件，' +
        '这一维按旧表判等于没判：' + hintRot.join(' ／ ') +
        '（去那些文件里 grep 回真句子；确实换了地方就同步搬这张表，⛔ 不许把探针放宽成扫得到、也不许删行凑绿）');
      statsHint = 'rot';
    } else if (hintBody.length) {
      problems.push('hint 出路维有 ' + hintBody.length + ' 行取不出"放行那本账"的函数体（改名或整发删了）：' +
        hintBody.join(' ／ ') + ' —— 出路那一头读不回原文，这一维就没有对照面：' +
        '回上面点名的文件里 grep 真方法名搬表，⛔ 不许把 `path` 缩成整份文件来蒙过这一格');
      statsHint = 'no-body';
    } else if (hintDenyBad.length && hintBad.length) {
      // 两族语义不同（一句把不需要说成出路、一句把出路说成不需要），谁都不顶掉谁，判定单占一格
      problems.push('有 ' + hintDenyBad.length + ' 行散文说不需要这枚开关、出路却在读它，另有 ' + hintBad.length +
        ' 行把开关写成立刻放行的出路、那条路却不读它（#207 第三支 ／ #190）：' +
        hintDenyBad.join(' ／ ') + ' ／ ' + hintBad.join(' ／ '));
      statsHint = 'deny-broken+false-way';
    } else if (hintDenyBad.length) {
      problems.push('有 ' + hintDenyBad.length + ' 行散文说不用开这枚开关，出路那条路却在读它（#207 第三支）：' +
        hintDenyBad.join(' ／ ') + ' —— 这一支钉的是"话与代码分家"：要么改文案（改成推荐就走 #190 那一支，' +
        '必须真读才绿），要么这条路本不该碰这枚开关');
      statsHint = 'deny-broken';
    } else if (hintBad.length) {
      problems.push('有 ' + hintBad.length + ' 句日志提示把开关写成了立刻放行的出路，而那条路根本不读它（#190）：' +
        hintBad.join(' ／ '));
      statsHint = 'false-way';
    } else {
      statsHint = (hintScopedN || hintDenyOkN) ? 'covered' : 'none';
    }
  }

  if (inp.selfCheck && inp.selfCheck.ok !== true) {
    problems.push('libs/diagnose.js 的 selfCheck() 没通过: ' + (inp.selfCheck.problems || []).join('；'));
  }

  return {
    problems: problems,
    fatal: false,
    stats: {
      rules: rules.length,
      needles: rules.reduce(function (a, r) { return a + (r.needles || []).length; }, 0),
      progress: progress.length,
      sites: inp.sites || 0,
      texts: texts.length,
      dropped: inp.dropped || 0,
      actions: actions.length,
      labels: statsLabels,
      studyRe: statsStudyRe,
      family: Array.isArray(inp.family) ? inp.family.length : 0,
      familyOk: statsFamily,
      promise: statsPromise,
      quote: statsQuote,
      noteQuote: statsNote,
      giveup: statsGiveup,
      landing: statsLanding,
      prose: statsProse,
      bubble: statsBubble,
      bubbleAdvice: statsBubbleAdvice,
      bubbleLand: statsBubbleLand,
      bubbleSpeak: bubbleSpeak,
      bubbleQuiet: bubbleQuiet,
      bubbleRows: bubbleRows.length,
      cover: statsCover,
      coverRows: coverRowsN,
      coverTypes: coverTypesN,
      rulesTotal: rules.length,
      hint: statsHint,
      hintScoped: hintScopedN,
      hintOk: hintOkN,
      hintDeny: hintDenyN,
      hintDenyOk: hintDenyOkN,
      hintDenyBad: hintDenyBad.length,
      hintRows: Array.isArray(inp.hintProof) ? inp.hintProof.length : HINT_RELEASE_PROOF.length,
      rulesAct: actSet.length,
      minSpeak: inp.minSpeak
    }
  };
}

function realInput() {
  var D = require(DIAGNOSE);
  var srcs = sourceFiles().map(function (f) { return { f: f, src: read(f) }; });
  var e = emitNameTexts(srcs);
  var popupSrc = '';
  try { popupSrc = read(POPUP); } catch (err) { popupSrc = ''; }
  var contentSrc = '';
  try { contentSrc = read(CONTENT); } catch (err2) { contentSrc = ''; }
  var petSrc = '';
  try { petSrc = read(PET); } catch (err3) { petSrc = ''; }
  var bgSrc = '';
  try { bgSrc = read(BACKGROUND); } catch (err4) { bgSrc = ''; }
  var diagSrc = '';
  try { diagSrc = read(DIAGNOSE); } catch (err5) { diagSrc = ''; }
  // 判据 12 的字样落点：按钮真身（popup.html）、卡片按钮字样（pet.js）、教用户按哪个键（manual.html）。
  var htmlSrc = '';
  try { htmlSrc = read(POPUP_HTML); } catch (err6) { htmlSrc = ''; }
  var manSrc = '';
  try { manSrc = read(MANUAL); } catch (err7) { manSrc = ''; }
  // 判据 17 交**剥注释那一份**当对照面，原文面只当成因证人（批次 413 / 队列 #216）；
  // 判据 12 的 uiHaystack 自己在里面逐份剥，这里仍交原文，两条接线互不影响。
  var manFace = manualFace(manSrc);
  var ui = uiHaystack([
    { f: 'popup/popup.html', src: htmlSrc },
    { f: 'popup/pet.js', src: petSrc },
    { f: 'docs/manual.html', src: manSrc }
  ]);
  return {
    rules: D.RULES,
    uiText: ui.text,
    uiMissing: ui.missing,
    uiStripped: ui.stripped,
    progress: D.PROGRESS_NEEDLES,
    family: D.GIVEUP_FAMILY,
    minSpeak: minSpeakFrom(contentSrc),
    bubbleSrc: bubbleSrcFrom(contentSrc),
    nameTexts: e.texts,
    sites: e.sites,
    dropped: e.dropped,
    actions: uiActionsFrom(popupSrc),
    notes: cardNotesFrom(popupSrc),
    giveupSrc: giveupSrcFrom(srcs, GIVEUP_STORE_PROOF),
    landingSrc: landingSrcFrom(srcs, PAGE_LANDING_PROOF),
    // 判据 18 的两份取证面：`libs/diagnose.js` 不在 `sourceFiles()` 里，单独并进来（正控那一行的出处）
    hintSrc: hintSrcFrom(srcs.concat([{ f: DIAGNOSE, src: diagSrc }]), HINT_RELEASE_PROOF, false),
    hintRawSrc: hintSrcFrom(srcs.concat([{ f: DIAGNOSE, src: diagSrc }]), HINT_RELEASE_PROOF, true),
    labels: labelsFrom(petSrc),
    actionProse: diagSrc ? diagSrc : null,
    studyRe: { diag: reLiteral(diagSrc, 'REMEDY_STUDY_RE'), back: reLiteral(bgSrc, 'STUDY_URL_RE') },
    manualText: manFace.visible,
    manualTextRaw: manFace.raw,
    manualStripped: manFace.stripped,
    coverProof: REMEDY_COVER.map(function (r) { return { code: r.code, remedy: r.remedy, manualLine: r.manualLine }; }),
    limits: D.LIMITS,
    selfCheck: D.selfCheck()
  };
}

function audit() {
  var inp = realInput();
  var r = evaluate(inp);
  if (r.fatal) {
    console.log('[FATAL] ' + r.problems.join('\n[FATAL] '));
    return 1;
  }
  if (r.problems.length) {
    console.log('[FAIL] 医生规则表对不上代码（' + r.problems.length + ' 处，改规则别改判据）：');
    r.problems.forEach(function (p) { console.log('      ' + p); });
    return 1;
  }
  console.log('[ok]   医生规则表（' + r.stats.rules + ' 条规则 / ' + r.stats.needles + ' 条 needle / ' +
    r.stats.progress + ' 条推进字样）全部对着代码里真发过的那一句；' +
    '动作 ' + r.stats.actions + ' 种由弹窗接住、按钮字样表 ' + r.stats.labels + ' 行对上，' +
    '学习页正则两处 ' + r.stats.studyRe + '；advice 承诺维扫到 ' + r.stats.promise + ' 条、' +
    '书名号字样核过 ' + r.stats.quote + ' 枚（advice 与卡片 note 去重后；note 那一面 ' + r.stats.noteQuote +
    ' 枚，三份落点' + ((inp.uiMissing || []).length ? '少 ' + inp.uiMissing.join(' / ') : '齐全') +
    '、字样面按文件剥注释少 ' + (typeof inp.uiStripped === 'number' ? inp.uiStripped : '?') +
    ' 字（证人：这个数不为 0 才说明这一维真吃了剥注释面）' + '）；' +
    '落点维核过 ' + r.stats.giveup + ' 型（表 ' + GIVEUP_STORE_PROOF.length + ' 行的出处逐字扫回盘上）；' +
    '页面维核过 ' + r.stats.landing + ' 句指认页面的话（表 ' + PAGE_LANDING_PROOF.length + ' 行的探针逐字扫回盘上）；' +
    '散文数维 ' + r.stats.prose + '（注释里数的动作个数与表里读到的 ' + r.stats.rulesAct + ' 型并排核）；' +
    '页面承载维 ' + r.stats.bubble + '（表 ' + r.stats.bubbleRows + ' 枚探针逐字扫回 content.js 剥注释那一份；' +
    '各段函数体里建议 ' + (r.stats.bubbleAdvice || '未核') + ' 枚、落点 ' + (r.stats.bubbleLand || '未核') + ' 枚' +
    (typeof r.stats.minSpeak === 'number'
      ? '；门槛 severity≥' + r.stats.minSpeak + ' 的 ' + r.stats.bubbleSpeak + ' 型开得了口、' + r.stats.bubbleQuiet + ' 型永远只在卡片'
      : '；说话门槛读不出，开口那两格不参与') + '）；' +
    (r.stats.cover === 'not-covered'
      ? '出路覆盖维未核（夹具那一格不带这一维的对象，真跑才带）；'
      : '出路覆盖维 ' + r.stats.cover + '（表 ' + r.stats.coverRows + ' 枚出路，只覆盖规则 ' + r.stats.rulesTotal +
        ' 型里的 ' + r.stats.coverTypes + ' 型 —— 其余 ' + (r.stats.rulesTotal - r.stats.coverTypes) +
        ' 型这一维一个字都不核；核法是同一枚字样与它所在那整句要同时出现在手册与那一型的 advice 里' +
        '；对照面按注释剥掉 ' + (typeof inp.manualStripped === 'number' ? inp.manualStripped : '?') +
        ' 字（证人：不为 0 才说明 17 真吃了剥面而不是原文——原文面交回 ' +
        (typeof inp.manualTextRaw === 'string' ? inp.manualTextRaw.length : '无') + ' 字））；') +
    'hint 出路维 ' + r.stats.hint + '（表 ' + r.stats.hintRows + ' 行、点名开关又当作出路的 ' + r.stats.hintScoped +
    ' 行进射程、其中 ' + r.stats.hintOk + ' 行的出路真读那枚开关、' + r.stats.hintDeny +
    ' 行同句否认它管用（其中 ' + r.stats.hintDenyOk + ' 行核过那条路确实一个字都不读、' + r.stats.hintDenyBad +
    ' 行说不用开却在读）；核的是"那句提示点名的开关，放行这一本账的那条路读不读它"）；' +
    'selfCheck ' + (inp.selfCheck.total || 0) + ' 格全过' +
    '（发日志的调用点 ' + r.stats.sites + ' 处，取不出名字的 ' + r.stats.dropped + ' 处已计入旁证）');
  console.log('[ok]   放弃／媒体隔离一族 ' + r.stats.family + ' 个名字全都有针且够说话' +
    '（门槛 severity ' + r.stats.minSpeak + ' 从 content.js 读回来）');
  return 0;
}

function dump() {
  var inp = realInput();
  console.log(JSON.stringify({
    rules: inp.rules.length,
    needles: inp.rules.reduce(function (a, r) { return a + r.needles.length; }, 0),
    progress: inp.progress.length,
    emitSites: inp.sites,
    nameTexts: inp.nameTexts.length,
    dropped: inp.dropped,
    actions: inp.actions,
    family: (inp.family || []).length,
    familyNeedles: (function () {
      var out = [];
      (inp.family || []).forEach(function (n) {
        var hit = (inp.rules || []).filter(function (r) {
          return (r.needles || []).some(function (k) { return n.indexOf(k) !== -1; });
        }).map(function (r) { return r.code + '@' + r.severity; });
        out.push(n + ' → ' + (hit.join(' + ') || '没针'));
      });
      return out;
    })(),
    minSpeak: inp.minSpeak
  }, null, 2));
  return 0;
}

// ── 逐格对照 ────────────────────────────────────────────────────────
// 每格只破一道闸，并断言「红的恰好是这一道」。格数由 `tools/check.js` 第 35 项钉住，删一格就红。
// ⚠️ 干净夹具必须**两条规则各用一个动作** —— 只有一条动作时，「弹窗白挂一枚没人发的动作」
// 那一格会在**所有**夹具里恒红，于是每一格报的都不是自己那一刀（AGENTS §5「一条注入只破一层」同族）。
var BASE_SRC = [
  { f: 'a.js', src: "emitRuntimeLog('warn', 'demo fired', {a:1});" },
  { f: 'b.js', src: "appendRuntimeLog('info', 'settings needed');" },
  { f: 'c.js', src: "emitRuntimeLog('warn', '检测到别的扩展动了这一页，先关掉再看', {ids:1});" },
  // 判据 10 专用的那一发：**独立**的一条规则 + 独立的一条日志。不复用 demo fired —— 上面 B/C/D/F
  // 那些格子正好在改 demo 的 needles，共用的话每格都会多报一句"一族没针住"，
  // 于是每格报的都不是自己那一刀（AGENTS §5「一条注入只破一层」同一族）。
  { f: 'd.js', src: "emitRuntimeLog('warn', 'family give-up line', {c:3});" }
];
var BASE_FAMILY_SRC = BASE_SRC[3];
var BASE_RULES = [
  {
    code: 'demo', severity: 2, action: 'reload',
    needles: ['demo fired'], title: '演示一条', advice: '照建议做一次就行'
  },
  {
    code: 'demo2', severity: 1, action: 'open-settings',
    needles: ['settings needed', '检测到别的扩展动了这一页'],
    title: '第二条', advice: '去设置里补一下'
  },
  {
    code: 'giveup', severity: 2, action: '',
    needles: ['family give-up line'], title: '一族演示', advice: '照建议做一次就行'
  }
];
var BASE_ACTIONS = ['reload', 'open-settings'];
// 判据 11 的两样夹具：字样表与动作集合默认对齐；学习页正则两处默认逐字相同。
// 图案取自已有的正则对象而不是手抄字符串 —— `RegExp.source` 就是盘上那种写法，抄第二份会漂。
var BASE_STUDY_PAT = /\/mycourse\/studentstudy\b/i;
var BASE_LABELS = ['reload', 'open-settings'];
var BASE_STUDY_RE = {
  diag: { source: BASE_STUDY_PAT.source, flags: BASE_STUDY_PAT.flags },
  back: { source: BASE_STUDY_PAT.source, flags: BASE_STUDY_PAT.flags }
};
var BASE_LIMITS = { MAX_FINDINGS: 4, TITLE_MAX: 26, ADVICE_MAX: 72, EVIDENCE_MAX: 96, DIGEST_MAX: 900 };
// 判据 17 的夹具件：`COVER_NOT_APPLICABLE` 说的是「这一格不带这一维的对象」，不是「核过且没问题」。
// 打印那一行必须把这一格单独说成「未核」—— 五十多格共用一个 evaluate，让每格都被每一维判一次，
// 只会把各格原本要证的那一维淹掉（同 §5「判据自指 = 永远绿的空尺」那一族：宁可说没核，不许说通过）。
var COVER_NOT_APPLICABLE = { off: true };
var BASE_MANUAL_TEXT = '夹具手册那一句：去设置里补一下，照建议做一次就行。';
// 判据 17 那六格共用的夹具件：形状照着盘上真的那一型（`switch-budget`）抄，字样用假的那一枚，
// 免得夹具格一红就把真仓库那一行也顶脏（同 §5「每把刀只动一个维度」）。
var COVER_LINE = '想继续就手动进下一门，或者关掉再打开刷课重新起账';
var COVER_FIX = [
  { code: 'demo2', remedy: '手动进下一门', manualLine: COVER_LINE },
  { code: 'demo2', remedy: '关掉再打开刷课重新起账', manualLine: COVER_LINE }
];
var COVER_MANUAL = '夹具手册那一句：' + COVER_LINE + '。';
var COVER_MANUAL_MOVED = '夹具手册那一句被改写了：想继续就自己挑下一门，或者等六小时自动起账。';
// ⚠️ 这一枚只换**上下文**、两枚 `remedy` 短语原样留着 —— 钉的是 `manualLine` 那一把独立的钉子：
//    手册把整句改写而短语漂在别的句子里时，`doc-moved` 那一格看不见，只有这一格看得见（批次 391 / 队列 #196）。
var COVER_MANUAL_REWRITTEN = '夹具手册换了上下文：你也可以手动进下一门，或者关掉再打开刷课重新起账。';
var COVER_ADVICE = '去设置里补一下；也可手动进下一门，或关掉再打开刷课重新起账';
var COVER_ADVICE_SHORT = '去设置里补一下；也可手动进下一门';
// 名单里只放这一枚 —— 它真发得出（BASE_FAMILY_SRC）、被 severity 2 的规则针住（giveup），
// 所以 A 格在它身上是 0 条。名单为空时**所有**夹具都会多报一句，同样破格。
var BASE_FAMILY = ['family give-up line'];
var BASE_SPEAK = 2;
// 判据 12 的字样落点夹具：真源那三份在这里合成一枚 haystack，格子只改它不改判据。
var BASE_UI_TEXT = '<button id="start">开始运行</button><button id="testApi">检测 API 连接</button>\n' +
  'var DIAG_ACTION_LABEL = { reload: "重载这一页", "open-settings": "去设置里补" };\n' +
  '<b>效率模式</b>在 edge://settings/system';
// 卡片 note 的夹具（批次 378）：三条都是 `petDiagAction` 真回过的那一句的形状，只有一条引「」。
// 只数引了「」的那枚 —— 另外两条钉住"note 里没书名号"这一格不许算进射程。
var BASE_NOTES = ['填好后按「检测 API 连接」', '已重新加载学习页那一枚', '这一发没动，请对学习通页面按 F5'];
// 判据 13 的夹具：`demo`（挂 reload）默认按**内存型**登记 —— 内存型不说那句话也不算撒谎，
// A／Y／Z 那些格子才不会被这一维顺手多报一句（AGENTS §5「一条注入只破一层」）。
// 要量盘上型，格子自己把 `kind` 翻成 `disk`，别改判据。`giveup` 那一行 `action` 为空，
// 专门留着证明"表里有名但没挂按钮 = 不参与红绿"这一格。
var BASE_GIVEUP_PROOF = [
  { code: 'demo', kind: 'memory', where: 'x.js', probe: 'OMITONE_FIX_MEMTABLE', says: '夹具：这份表在内存里' },
  { code: 'giveup', kind: 'disk', where: 'y.js', probe: 'OMITONE_FIX_DISKTABLE', says: '夹具：这份表落盘但没挂按钮' }
];
var BASE_GIVEUP_SRC = {
  'x.js': 'this._t = new WeakMap(); var OMITONE_FIX_MEMTABLE = 1;',
  'y.js': 'store.set(k, v); var OMITONE_FIX_DISKTABLE = 1;'
};
// 判据 14 的夹具：`demo` 默认按**后台自抓型**登记（话里没指页面时不参与红绿），`demo2` 按**就在这一页型**登记。
// 两行都带一枚假探针（`OMITONE_FIX_*`），格子只改 advice 与 `kind`，不改判据。
var BASE_LANDING_PROOF = [
  { code: 'demo', kind: 'self-fetch', probes: [{ where: 'z.js', probe: 'OMITONE_FIX_SELFFETCH' }],
    says: '夹具：这一份数是后台自己抓的' },
  { code: 'demo2', kind: 'tab-read', probes: [{ where: 'w.js', probe: 'OMITONE_FIX_TABREAD' }],
    says: '夹具：这一份账就在这一页的文档里' }
];
var BASE_LANDING_SRC = {
  'z.js': 'var OMITONE_FIX_SELFFETCH = 1;',
  'w.js': 'var OMITONE_FIX_TABREAD = 1;'
};
// 判据 15 的夹具：默认写的是**与表里读到的型数一致**的那句（BASE_RULES 两型），A 格才是 0 条。
var BASE_ACTION_PROSE = '  // action：\'\' = 没有安全的自动动作（只能照建议手动做）；其余两个都是界面里本来就有的按钮\n';

// 判据 16 的夹具份：表里每一枚探针 + 五段函数体都在，函数体里零枚建议、零个落点 —— 盘上量到的就是这个形状。
// ⚠️ 档位那一发（批次 396 / 队列 #193）之后，这份夹具里**必须**同时有 `PET_BUBBLE_MAX`（通用档）与
//    `PET_BUBBLE_DOCTOR_MAX`（医生档）两枚常量和 `petBubbleCap` 那第五段：只留一枚的话，
//    「分档根本没落地」与「档位算了却没处读」两种坏法都能靠这份夹具蒙过去。
var BASE_BUBBLE_SRC = [
  '  const DOCTOR_ASK_MAX_CHARS = 280;',
  '  const PET_BUBBLE_MAX = 60;',
  '  const PET_BUBBLE_DOCTOR_MAX = 78;',
  '  const DOCTOR_SAY_MS = 10000;',
  '  function doctorAskModel(f) {',
  "    const user = '下面是本地体检给出的结论：\\n' +",
  "      '结论：' + String(f.title || '') + '\\n依据：' + String(f.evidence || '') + '\\n建议：' + String(f.advice || '');",
  '    return { body: user };',
  '  }',
  '  async function doctorDeliver(res) {',
  '    const f = res.findings[0];',
  "    if (!(Number(f.severity) >= DOCTOR_MIN_SEVERITY)) return doctorMark('quiet');",
  "    let line = String(f.title || '');",
  '    const a = await doctorAskBounded(f);',
  '    if (a && a.ok === true && a.text) line = String(a.text);',
  "    const said = pagePetSayFrom('diagnose', '体检：' + line, DOCTOR_SAY_MS, '', '', '', PET_BUBBLE_DOCTOR_MAX);",
  '    return said;',
  '  }',
  '  function pagePetSayFrom(name, line, ms, period, band, fam, max) {',
  "    const text = String(line || '');",
  '    if (!pagePet || !text || !pagePetSay(text, ms, max)) return \'\';',
  '    if (pagePet) {',
  '      pagePet.host.dataset.sayLine = pagePetBubbleText(text, max);',
  '      pagePet.host.dataset.sayCap = String(petBubbleCap(max));',
  '    }',
  '    return text;',
  '  }',
  '  function petBubbleCap(max) {',
  '    const n = Number(max);',
  '    return n > 0 ? n : PET_BUBBLE_MAX;',
  '  }',
  '  function pagePetSay(text, ms, max) {',
  '    const clean = String(text || \'\');',
  '    bubble.textContent = pagePetBubbleText(clean, max);',
  '    return true;',
  '  }',
  '  function pagePetBubbleText(text, max) {',
  '    const clean = String(text || \'\');',
  '    const cap = petBubbleCap(max);',
  "    return clean.length > cap ? clean.slice(0, cap - 3) + '…' : clean;",
  '  }',
  ''
].join('\n');

// 判据 18 的夹具两份面。`h.js` 的**注释**里躺着一句「弹窗『已完成任务重学』…都能恢复」：
// 剥注释那一面逐字扫不到它 —— 这正是 BS 那一刀要证的「raw 那一手不是摆设」，也是"注释里的假话
// 不许被静默忽略"两格分家的根据（同判据 15：被核的对象本身就是注释时取证面不许剥）。
var BASE_HINT_CODE = [
  "  var a = 'OMITONE_HINT_PLAIN 立刻恢复。';",
  '  _isGivenUp: function (k) { return !!k && false; },',
  '  if (this.configs.restudy) { app._redoFinished(); }',
  "  var b = '想重刷就去设置里开「已完成任务重学」';",
  ''
].join('\n');
var BASE_HINT_COMMENT = '  // 老说明：弹窗「已完成任务重学」与 xxtAI.clear() 都能恢复\n';
var BASE_HINT_SRC = { 'h.js': BASE_HINT_CODE };
var BASE_HINT_SRC_RAW = { 'h.js': BASE_HINT_COMMENT + BASE_HINT_CODE };
// 两行夹具：一行**没点名**开关（退出射程，就是 #190 修完的形状），一行点名且出路真读它（正控）。
// 假探针 `_isGivenUp: function` 与假字样 `OMITONE_HINT_*` 都刻意不像盘上名字，免得夹具红顶脏真表。
var BASE_HINT_PROOF = [
  {
    key: 'demo-hint', where: 'h.js', needle: 'OMITONE_HINT_PLAIN 立刻恢复。',
    names: '已完成任务重学', configKey: 'restudy',
    path: [{ file: 'h.js', marker: '_isGivenUp: function' }],
    says: '夹具：这句只提控制台那一发，没点名开关'
  },
  {
    key: 'demo-true', where: 'h.js', needle: '想重刷就去设置里开「已完成任务重学」',
    names: '已完成任务重学', configKey: 'restudy',
    path: [{ file: 'h.js', marker: '' }],
    says: '夹具：正控 —— 这一句点名的开关真被读到'
  }
];
var BASE_HINT_RAW_ROW = {
  key: 'demo-note', where: 'h.js', raw: true,
  needle: '弹窗「已完成任务重学」与 xxtAI.clear() 都能恢复',
  names: '已完成任务重学', configKey: 'restudy',
  path: [{ file: 'h.js', marker: '_isGivenUp: function' }],
  says: '夹具：注释里那句同样按盘上读法是假出路'
};

/** @param {{srcs?:Array, rules?:Array, actions?:Array, progress?:Array, selfCheck?:Object,
 *           family?:Array|null, minSpeak?:number|null}} over */
function baseInput(over) {
  over = over || {};
  var e = emitNameTexts(over.srcs || BASE_SRC);
  // 判据 17 的对照面（批次 413 / 队列 #216）：夹具默认**原文面与剥面同值**（那份手册没有注释），
  // 谁要测「只活在注释里」那一形就自己把 `manualText`（剥面）与 `manualTextRaw`（原文）分两枚塞进来。
  // ⛔ 默认不许写成 `undefined` —— 那会让 `no-raw-face` 那一格在下面五十来格里同时红一遍。
  var manText = over.manualText === undefined ? BASE_MANUAL_TEXT : (over.manualText === null ? '' : over.manualText);
  return {
    rules: JSON.parse(JSON.stringify(over.rules || BASE_RULES)),
    progress: over.progress || [],
    family: over.family === null ? null : (over.family || BASE_FAMILY).slice(),
    minSpeak: over.minSpeak === undefined ? BASE_SPEAK : over.minSpeak,
    bubbleSrc: over.bubbleSrc === null ? '' : (over.bubbleSrc === undefined ? BASE_BUBBLE_SRC : over.bubbleSrc),
    bubbleProof: over.bubbleProof === undefined ? JSON.parse(JSON.stringify(PAGE_SPEAK_PROOF)) : over.bubbleProof,
    nameTexts: e.texts,
    sites: e.sites,
    dropped: e.dropped,
    actions: (over.actions || BASE_ACTIONS).slice(),
    labels: over.labels === null ? null : (over.labels || BASE_LABELS).slice(),
    studyRe: over.studyRe || BASE_STUDY_RE,
    uiText: over.uiText === null ? null : (over.uiText === undefined ? BASE_UI_TEXT : over.uiText),
    uiMissing: over.uiMissing || [],
    notes: over.notes === null ? null : (over.notes === undefined ? BASE_NOTES.slice() : over.notes.slice()),
    giveupProof: over.giveupProof === undefined ? JSON.parse(JSON.stringify(BASE_GIVEUP_PROOF)) : over.giveupProof,
    giveupSrc: over.giveupSrc === undefined ? JSON.parse(JSON.stringify(BASE_GIVEUP_SRC)) : over.giveupSrc,
    landingProof: over.landingProof === undefined ? JSON.parse(JSON.stringify(BASE_LANDING_PROOF)) : over.landingProof,
    landingSrc: over.landingSrc === undefined ? JSON.parse(JSON.stringify(BASE_LANDING_SRC)) : over.landingSrc,
    actionProse: over.actionProse === null ? null : (over.actionProse === undefined ? BASE_ACTION_PROSE : over.actionProse),
    limits: BASE_LIMITS,
    // 判据 17 在夹具里默认**不带对象**（下面五十来格只改自己那一维，谁都不该被这一维顺带红一次）；
    // 真跑走 realInput 交给它的那张表 —— 要测这一维的格子自己把 coverProof/manualText 塞进来。
    coverProof: over.coverProof === undefined ? COVER_NOT_APPLICABLE : over.coverProof,
    manualText: manText,
    manualTextRaw: over.manualTextRaw === undefined ? manText : over.manualTextRaw,
    manualStripped: over.manualStripped === undefined ? 0 : over.manualStripped,
    // 判据 18 默认给一份**自洽**的表与两份面：表里既有点名开关的行（正控），也有不点名的行（射程缩看得见），
    // 五十多格只改自己那一维时不会被这一维顺带红一次（AGENTS §5「一条注入只破一层」同一族）。
    hintProof: over.hintProof === undefined ? JSON.parse(JSON.stringify(BASE_HINT_PROOF)) : over.hintProof,
    hintSrc: over.hintSrc === undefined ? JSON.parse(JSON.stringify(BASE_HINT_SRC)) : over.hintSrc,
    hintRawSrc: over.hintRawSrc === undefined ? JSON.parse(JSON.stringify(BASE_HINT_SRC_RAW)) : over.hintRawSrc,
    selfCheck: over.selfCheck || { ok: true, total: 1, problems: [] }
  };
}

var CELLS = [
  {
    pin: 'A 干净夹具 → 0 条',
    run: function () { return evaluate(baseInput()); },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'B needle 代码里没有 → 点名那条规则',
    run: function () {
      var i = baseInput();
      i.rules[0].needles = ['demo fired but never logged'];
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: 'needle「demo fired but never logged」' }
  },
  {
    pin: 'C 只在注释里提到 → 两条 needle 都算没发过',
    run: function () {
      return evaluate(baseInput({
        srcs: [{
          f: 'x.js',
          src: "// emitRuntimeLog('warn', 'demo fired');\nvar y = 1;\n/*\nappendRuntimeLog('info', 'settings needed');\n*/\n" +
            BASE_SRC[2].src
        }, BASE_FAMILY_SRC]
      }));
    },
    want: { fatal: false, count: 2, has: 'needle「demo fired」' }
  },
  {
    pin: 'D 名字长在别的调用里（不是 emit 那一发）→ 不算',
    run: function () {
      return evaluate(baseInput({ srcs: [{ f: 'x.js', src: "foo('demo fired');" }].concat(BASE_SRC.slice(1)) }));
    },
    want: { fatal: false, count: 1, has: 'needle「demo fired」' }
  },
  {
    pin: 'E 同一条 needle 属于两条规则 → 点名两条',
    run: function () {
      var i = baseInput();
      i.rules[1].needles = ['demo fired'];
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '同时属于 demo 与 demo2' }
  },
  {
    pin: 'F needles 为空 → 恒不触发要响',
    run: function () {
      var i = baseInput();
      i.rules[0].needles = [];
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: 'needles 是空的' }
  },
  {
    pin: 'G 动作弹窗不认 → 点名那个动作（顺带 reload 变白挂）',
    run: function () {
      var i = baseInput();
      i.rules[0].action = 'rerun-study';
      // 字样表跟着这一型改：这一格要红的**只有**「弹窗那侧不认」——把判据 11 顺带拽红，
      // 下一轮有人删判据 11 时这一格会悄悄变绿，等于两把闸互相顶班（AGENTS §5 那条「每格只在自己身上红」）。
      i.labels = ['rerun-study', 'open-settings'];
      return evaluate(i);
    },
    want: { fatal: false, count: 2, has: '弹窗的 petDiagAction 不认' }
  },
  {
    pin: 'H severity 越界 → 点名那一格',
    run: function () {
      var i = baseInput();
      i.rules[0].severity = 7;
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '不是 0..3 的整数' }
  },
  {
    pin: 'I title 超上限 → 会被截断要响',
    run: function () {
      var i = baseInput();
      i.rules[0].title = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '超上限' }
  },
  {
    pin: 'J 推进字样没发过 → 单独点名',
    run: function () {
      return evaluate(baseInput({ progress: ['study next unit'] }));
    },
    want: { fatal: false, count: 1, has: 'PROGRESS_NEEDLES' }
  },
  {
    pin: 'K 规则表空 → FATAL（不许打印通过）',
    run: function () {
      return evaluate(baseInput({ rules: [] }));
    },
    want: { fatal: true }
  },
  {
    pin: 'L 弹窗源码读不到而规则有动作 → FATAL',
    run: function () {
      return evaluate(baseInput({ actions: [] }));
    },
    want: { fatal: true, count: 1, has: '读不出任何动作' }
  },
  {
    pin: 'M 弹窗白挂一枚没人发的动作 → 点名',
    run: function () {
      return evaluate(baseInput({ actions: BASE_ACTIONS.concat(['drop-table']) }));
    },
    want: { fatal: false, count: 1, has: '白挂的按钮' }
  },
  {
    pin: 'N selfCheck 没通过 → 转述它自己的话',
    run: function () {
      return evaluate(baseInput({
        selfCheck: { ok: false, total: 2, problems: ['s3: 期望 issue，实得 healthy'] }
      }));
    },
    want: { fatal: false, count: 1, has: 'selfCheck() 没通过' }
  },
  {
    pin: 'O 阴性对照：注释与真代码混在一处，真代码那一发必须算发过',
    run: function () {
      return evaluate(baseInput({
        srcs: [{
          f: 'o.js',
          src: "// 这条以前叫别的名字，别照抄\nemitRuntimeLog('warn', 'demo fired');\n" +
            BASE_SRC[1].src + '\n' + BASE_SRC[2].src + '\n' + BASE_FAMILY_SRC.src
        }]
      }));
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'P 整句中文的日志名必须收进真源（承重：不许退回第 32 项那条 `[a-z]` 形状筛）',
    run: function () {
      var e = emitNameTexts(BASE_SRC);
      var has = e.texts.some(function (t) { return t.indexOf('检测到别的扩展动了这一页') !== -1; });
      return {
        fatal: false,
        problems: has ? [] : ['整句中文的日志名被形状筛丢掉了 —— keepShape 那一格没生效，' +
          '于是 foreign-ext 那一条规则会永远命中不了'],
        stats: {}
      };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'Q 一族名单读不出 → 单独说话（不许塌进「都覆盖了」）',
    run: function () { return evaluate(baseInput({ family: null })); },
    want: { fatal: false, count: 1, has: '名单读不出来' }
  },
  {
    pin: 'R 一族里的名字代码里没发过 → 点名那一条（承重：#139 摘掉名字要响）',
    run: function () { return evaluate(baseInput({ family: ['demo fired', 'give-up line nobody emits'] })); },
    want: { fatal: false, count: 1, has: 'give-up line nobody emits' }
  },
  {
    pin: 'S 名字真发得出来却没有针命中 → 点名补规则（承重：摘掉规则 needles 就是这个形状）',
    run: function () {
      var srcs = BASE_SRC.concat([{ f: 'd.js', src: "emitRuntimeLog('warn', 'task point handed over, nobody covers', {b:2});" }]);
      return evaluate(baseInput({ srcs: srcs, family: ['demo fired', 'task point handed over, nobody covers'] }));
    },
    want: { fatal: false, count: 1, has: '没有任何规则的针命中它' }
  },
  {
    pin: 'T 有针但那条规则低于说话门槛 → 点名「她也一个字都不会说」',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      // 把"针住这一族的那条规则"整条降到门槛以下 —— 按名字找不抗不住改名，按"谁针住它"找才对
      rules.forEach(function (r) {
        if ((r.needles || []).some(function (k) { return BASE_FAMILY[0].indexOf(k) !== -1; })) r.severity = 1;
      });
      return evaluate(baseInput({ rules: rules }));
    },
    want: { fatal: false, count: 1, has: '低于说话门槛' }
  },
  {
    pin: 'U 说话门槛读不出 → 单独占一格（不许按"门槛 0"放行）',
    run: function () { return evaluate(baseInput({ minSpeak: null })); },
    want: { fatal: false, count: 1, has: 'DOCTOR_MIN_SEVERITY 读不出来' }
  },
  {
    pin: 'V 字样表与动作集合两个方向都不对 → 各点名（少一型画不出按钮 / 白登记一行）',
    run: function () {
      var miss = evaluate(baseInput({ labels: ['reload'] })).problems.join('；');
      var extra = evaluate(baseInput({ labels: BASE_LABELS.concat(['close-tab']) })).problems.join('；');
      return {
        fatal: false,
        problems: (miss.indexOf('在 pet.js 的字样表里没有那一行') < 0 ? ['少一型那一支没点名：' + miss.slice(0, 60)] : [])
          .concat(extra.indexOf('白登记的字样') < 0 ? ['白登记那一支没点名：' + extra.slice(0, 60)] : [])
      };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'W 字样表整块读不出 → 单独说话（不许打印「按钮都对得上」）',
    run: function () {
      var r = evaluate(baseInput({ labels: null }));
      // 另一张脸：尺自己那枚**读取函数**也要能在源码上红。只喂 labels:null 等于跳过 labelsFrom，
      // 声明改名这种最像会发生的事（重构表名）反而没人盯着 —— 反向验证 A2 就是在这瞎的。
      var okText = 'var DIAG_ACTION_LABEL = { reload: "重载这一页", "open-settings": "去设置里补" };\n' +
        '  var x = { other: 1 }; log(DIAG_ACTION_LABEL[k]);';
      var renamed = 'var DIAG_LABEL_RENAMED = { reload: "a", "open-settings": "b" };\n' +
        '  var y = { reload: 2, "open-settings": 3 }; log(DIAG_ACTION_LABEL[k]);';
      var parsed = labelsFrom(okText);
      var missed = labelsFrom(renamed);
      var extra = [];
      if (!Array.isArray(parsed) || parsed.join(',') !== 'reload,open-settings') {
        extra.push('尺自己没从声明里读出键名（拿到 ' + JSON.stringify(parsed) + '）—— 字样表这一维等于没验');
      }
      if (missed !== null) {
        extra.push('声明改名后尺仍读出一张表（拿到 ' + JSON.stringify(missed) + '）—— 它锚的是使用处而不是声明，' +
          '红会红在错的那一句上，撞上形状合口味的块还会打印「都对得上」');
      }
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'DIAG_ACTION_LABEL 读不出来' }
  },
  {
    pin: 'X 学习页正则两处漂了 → 点名两边；只读到一处也算没验到',
    run: function () {
      var drift = evaluate(baseInput({ studyRe: {
        diag: { source: '\\/mycourse\\/studentstudy\\b', flags: 'i' },
        back: { source: '\\/mycourse\\/student', flags: 'i' }
      } })).problems.join('；');
      var half = evaluate(baseInput({ studyRe: { diag: BASE_STUDY_RE.diag, back: null } })).problems.join('；');
      return {
        fatal: false,
        problems: (drift.indexOf('两处漂了') < 0 ? ['漂移那一支没点名：' + drift.slice(0, 60)] : [])
          .concat(half.indexOf('只读到一处') < 0 ? ['读不到那一支没单独说话：' + half.slice(0, 60)] : [])
      };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'Y advice 承诺按钮做不到的那一步 → 点名那条规则（#182 裁①口径）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '重新加载扩展，再按 F5 刷新学习通页面';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '承诺了按钮做不到的那一步' }
  },
  {
    pin: 'Z 同句写明那一发是手动做的 → 不报（绿控：不许一刀切禁掉"扩展"两个字）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '先点「重载这一页」；还不行就去 edge://extensions 自己重载扩展';
      return evaluate(i);
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AA advice 引的界面字样盘上扫不到 → 点名那枚字样与引用它的规则',
    run: function () {
      var i = baseInput();
      i.rules[1].advice = '去设置里填好 Key，再点「检测连接」确认';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '在盘上扫不到' }
  },
  {
    pin: 'AB 界面字样三份都读不出 → 单独说话（不许打印「都对得上」）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '先点「重载这一页」刷新这一页';
      i.uiText = null;
      var r = evaluate(i);
      var extra = [];
      // 只验"吭了一声"不够：那一发被摘掉时红话还在、分档却塌成数字，ok 行会打印「核过 3 枚」这句假话
      if (r.stats.quote !== 'unreadable') extra.push('三份读不出却把字样维打印成 ' + r.stats.quote);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '三份都读不出来' }
  },
  {
    pin: 'AC 三支一条都没扫到 → 各自打印 none（绿控：没扫到不许塌成通过）',
    run: function () {
      var i = baseInput();
      i.rules.forEach(function (r) { r.action = ''; r.advice = '照建议做一次就行'; });
      i.actions = [];
      i.labels = [];
      i.notes = [];
      var r = evaluate(i);
      var extra = [];
      if (r.stats.promise !== 'none') extra.push('承诺维一条没扫到却打印 ' + r.stats.promise);
      if (r.stats.quote !== 'none') extra.push('字样维一条没扫到却打印 ' + r.stats.quote);
      if (r.stats.noteQuote !== 'none') extra.push('note 字样一条没扫到却打印 ' + r.stats.noteQuote);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AD 卡片 note 引的界面字样盘上扫不到 → 点名那枚字样并写明是 note 在引它',
    run: function () {
      var i = baseInput();
      i.notes = ['已跳到「不存在的栏」，填好后按「检测 API 连接」'];
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: 'note 在引它' }
  },
  {
    pin: 'AE note 整发取不出（petDiagAction 改名或删了）→ 单独说话（不许打印「都对得上」）',
    run: function () {
      var i = baseInput();
      i.notes = null;
      var r = evaluate(i);
      var extra = [];
      if (r.stats.noteQuote !== 'unreadable') extra.push('取不出却打印 ' + r.stats.noteQuote);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '卡片 note 那一发取不出来' }
  },
  {
    pin: 'AF note 与 advice 引同一枚假字样 → 只报一次而两个出处都点名（绿控：不许按来源数两遍）',
    run: function () {
      var i = baseInput();
      i.rules[1].advice = '去设置里填好 Key，再点「假按钮」确认';
      i.notes = ['填好后按「假按钮」'];
      var r = evaluate(i);
      var extra = [];
      if (r.stats.noteQuote !== '1') extra.push('note 射程报 ' + r.stats.noteQuote + '（应 1 枚）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: ' / note 在引它' }
  },
  {
    pin: 'AG 落盘那一型却说"重载就清掉" → 点名假出路',
    run: function () {
      var i = baseInput();
      i.giveupProof[0].kind = 'disk';
      i.rules[0].advice = '重载这一页就清掉这份名单，接着往下刷';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '这一句是假出路' }
  },
  {
    pin: 'AH 落盘那一型挂着按钮却只字未提"重载不清它" → 点名（#184 现场形状）',
    run: function () {
      var i = baseInput();
      i.giveupProof[0].kind = 'disk';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: 'advice 却一个字没讲' }
  },
  {
    pin: 'AI 内存那一型说"重载清不掉" → 点名低估出路（同族反方向）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '重载这一页也不会清掉它，只能手动做一次';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.giveup !== '1') extra.push('在射程里的型数报 ' + r.stats.giveup + '（应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '把做得到的那一步说成做不到' }
  },
  {
    pin: 'AJ 落盘那一型写明"重载不清这份名单" → 不报（绿控：只许讲清，不许一刀切禁掉"重载"）',
    run: function () {
      var i = baseInput();
      i.giveupProof[0].kind = 'disk';
      i.rules[0].advice = '这一处 24 小时内不再尝试；重载这一页不清这份名单，手动做一次';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.giveup !== '1') extra.push('在射程里的型数报 ' + r.stats.giveup + '（应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AK 落点表被清空 → 单独说话（不许把"没行可判"读成通过）',
    run: function () {
      var i = baseInput();
      i.giveupProof = [];
      var r = evaluate(i);
      var extra = [];
      if (r.stats.giveup !== 'unreadable') extra.push('表空却打印 ' + r.stats.giveup);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '落点维那张表是空的' }
  },
  {
    pin: 'AL 抄的表对不上盘（名单落点被搬走或改名）→ 单独说话并给出处',
    run: function () {
      var i = baseInput();
      i.giveupSrc = { 'x.js': 'var moved = 1;' };
      var r = evaluate(i);
      var extra = [];
      if (r.stats.giveup !== 'unreadable') extra.push('探针扫不到却打印 ' + r.stats.giveup + '（分档没钉住就是空尺）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '落点维有' }
  },
  {
    pin: 'AM 那一型换了动作（不再挂重载按钮）→ 不报，但射程要印成 none（绿控：缩了要看得见）',
    run: function () {
      var i = baseInput();
      i.giveupProof[0].kind = 'disk';
      i.rules[0].action = 'open-settings';
      i.actions = ['open-settings'];
      i.labels = ['open-settings'];
      // 这一格把表里的动作撤掉了一型，注释就得跟着改口径 —— 不改会让散文维顺手多报一句，
      // 于是这一格报的不再是自己那一刀（AGENTS §5「一条注入只破一层」）。
      i.actionProse = "  // action：'' = 没有安全的自动动作；其余一种都是界面里本来就有的按钮\n";
      var r = evaluate(i);
      var extra = [];
      if (r.stats.giveup !== 'none') extra.push('一型都不在射程里却打印 ' + r.stats.giveup);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AN 后台自抓那一型让用户刷新首页却不讲清 → 点名假落点（#186 现场形状）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '刷新课程首页再看一次，读不出就停在这一门等';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== '1') extra.push('射程里的句子数报 ' + r.stats.landing + '（应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '指认了刷新那一页' }
  },
  {
    pin: 'AO 否了旧落点又点出真正会重新触发的那一发 → 不报（绿控：只许讲清，不许一刀切禁掉"首页"两个字）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '刷新课程首页没用：数是后台抓的；重载学习页那一枚才会重新问一次';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== '1') extra.push('合规那句也不许退出射程，却打印 ' + r.stats.landing);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AP 只否了旧落点、没给真正会重新触发的那一发 → 点名（同一族的第二张脸）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '刷新课程首页没用：那个数不是从这一页读的';
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: '没点出真正会重新触发的那一发' }
  },
  {
    pin: 'AQ 就在这一页那一型却说"重载这一页没用" → 点名低估出路（反方向）',
    run: function () {
      var i = baseInput();
      i.rules[1].advice = '重载这一页没用，得去手动点一次下一节';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== '1') extra.push('反方向那一发也占射程，却打印 ' + r.stats.landing);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '话里却说重载它没用' }
  },
  {
    pin: 'AR 「回课程首页看未完成的任务点」不是刷新指认 → 不报且射程印 none（绿控：防误报去补作业那句）',
    run: function () {
      var i = baseInput();
      i.rules[0].advice = '回课程首页看未完成的任务点，补齐才会换下一门';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== 'none') extra.push('没有一句指认刷新却打印 ' + r.stats.landing);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AS 页面维那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    run: function () {
      var i = baseInput();
      i.landingProof = [];
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== 'unreadable') extra.push('表空却打印 ' + r.stats.landing);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面维那张表是空的' }
  },
  {
    pin: 'AT 页面维的探针扫不到盘上的字（落点被搬走或改名）→ 单独说话并给出处',
    run: function () {
      var i = baseInput();
      // 两份源码都在，只是探针那行字没了 —— 只走「扫不到字」这一支，不许靠「整份读不到」凑数
      i.landingSrc = { 'z.js': 'var moved = 1;', 'w.js': 'var OMITONE_FIX_TABREAD = 1;' };
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== 'unreadable') extra.push('探针扫不到却打印 ' + r.stats.landing + '（分档没钉住就是空尺）');
      if (r.problems.join(' ').indexOf('在 z.js 里扫不到') < 0) extra.push('没点名扫不到的那一处落在哪个文件');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面维有 1 条探针扫不到盘上的字' }
  },
  {
    pin: 'AU 页面维的出处整份读不到（文件被删或改名）→ 单独说话并点名是哪一份',
    run: function () {
      var i = baseInput();
      // 反过来的形状：字都在，只是少了一份文件 —— 只走「整份读不到」这一支
      i.landingSrc = { 'z.js': 'var OMITONE_FIX_SELFFETCH = 1;' };
      var r = evaluate(i);
      var extra = [];
      if (r.stats.landing !== 'unreadable') extra.push('文件缺了却打印 ' + r.stats.landing + '（分档没钉住就是空尺）');
      if (r.problems.join(' ').indexOf('w.js 整份读不到') < 0) extra.push('没点名读不到的是哪一份出处');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面维有 1 条探针扫不到盘上的字' }
  },
  {
    pin: 'AV 注释数的动作个数 == 表里读到的型数 → 不报（绿控：对上时不许顺手多报一句）',
    run: function () {
      var i = baseInput();
      var r = evaluate(i);
      var extra = [];
      if (r.stats.prose !== 'match') extra.push('对上了却打印 ' + r.stats.prose + '（分档没钉住就是空尺）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'AW 注释写"其余三个"而表里只有两型 → 点名两边（#187 现场形状）',
    run: function () {
      var i = baseInput();
      i.actionProse = '  // action：\'\' = 没有安全的自动动作；其余三个都是界面里本来就有的按钮\n';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.prose !== 'drift') extra.push('数目漂了却打印 ' + r.stats.prose);
      var joined = r.problems.join(' ');
      if (joined.indexOf('规则表里真读到的只有 2 型') < 0) extra.push('没把表里读到的型数并排印出来');
      if (joined.indexOf('reload / open-settings') < 0) extra.push('没点名到底是哪两型（只报个数字没人能改）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '注释说 action「其余三个」＝3 型' }
  },
  {
    pin: 'AX 锚句改了措辞或整行删掉 → 单独说话（不许把"扫不到"塌成通过）',
    run: function () {
      var i = baseInput();
      i.actionProse = '  // action 的取值见 popup 那侧\n';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.prose !== 'missing') extra.push('锚句没了却打印 ' + r.stats.prose);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '扫不到 `action` 那行讲"其余…"的注释' }
  },
  {
    pin: 'AY 锚句在但数词读不出（写成「其余几个」）→ 单独说话（不许猜一个数）',
    run: function () {
      var i = baseInput();
      i.actionProse = '  // action：\'\' = 没有安全的自动动作；其余好几个都是界面里本来就有的按钮\n';
      var r = evaluate(i);
      var extra = [];
      if (r.stats.prose !== 'unreadable') extra.push('数词读不出却打印 ' + r.stats.prose + '（与"锚句没了"不是一格）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '读不出里面的数词' }
  },
  {
    pin: 'AZ 注释源码整份读不到（文件被删或改名）→ 单独说话并点名是哪一份',
    run: function () {
      var i = baseInput();
      i.actionProse = null;
      var r = evaluate(i);
      var extra = [];
      if (r.stats.prose !== 'no-source') extra.push('源码缺了却打印 ' + r.stats.prose + '（与"锚句改了措辞"不是一格）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '读不到 `libs/diagnose.js` 的源码' }
  },
  {
    pin: 'BA 页面承载维探针全中、函数体里零枚建议零个落点 → 不报（绿控：这一维对上时不许顺手多报一句）',
    run: function () {
      var r = evaluate(baseInput());
      var extra = [];
      if (r.stats.bubble !== 'silent') extra.push('形状对上却打印 ' + r.stats.bubble);
      if (r.stats.bubbleSpeak !== 2 || r.stats.bubbleQuiet !== 1) {
        extra.push('开口旁证算错：门槛以上 ' + r.stats.bubbleSpeak + ' / 以下 ' + r.stats.bubbleQuiet + '（夹具应 2 / 1）');
      }
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'BB 气泡开始把建议印进去 → 点名哪一段（#188 落地了要先搬台账）',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("let line = String(f.title || '');",
        "let line = String(f.title || '');\n    line = line + ' —— ' + String(f.advice || '');");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'moved') extra.push('行为变了却打印 ' + r.stats.bubble + '（探针仍全中，这一格必须认得出"改了行为"）');
      if (r.stats.bubbleSpeak !== 2) extra.push('改了承载就不算开口数？报 ' + r.stats.bubbleSpeak);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面那一发开始把建议印进气泡了（doctorDeliver×1）' }
  },
  {
    pin: 'BC 页面那一发开始挂落点 → 点名是哪一段的哪一种',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("bubble.textContent = pagePetBubbleText(clean, max);",
        "bubble.textContent = pagePetBubbleText(clean, max);\n    bubble.addEventListener('click', openPanel);");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'moved') extra.push('挂了落点却打印 ' + r.stats.bubble);
      if (String(r.stats.bubbleLand).indexOf('pagePetSay') < 0) extra.push('没点名落点长在哪一段：' + r.stats.bubbleLand);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: "开始挂落点了（pagePetSay 里的「addEventListener」×1）" }
  },
  {
    // 批次 389 / 队列 #194：`cap-wired` 那一枚的存在理由就是这一格 —— 调用点不再消费那一份上限、
    // 改回自己抄一句，只钉 `cap` 的话两枚一起还绿，而"可见文本与归因格分家"正是那条要防的事。
    pin: 'BC-2 上限那一发搬走了、调用点自己抄一份 → cap-wired 单独红（不许只钉 cap 就当对上）',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("bubble.textContent = pagePetBubbleText(clean, max);",
        "bubble.textContent = clean.length > 60 ? clean.slice(0, 57) + '…' : clean;");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('分家了却打印 ' + r.stats.bubble + '（这一格必须认得出"上限没被消费"）');
      if (String(r.problems.join(' ')).indexOf('cap-wired') < 0) extra.push('没点名是哪一枚探针扫不到：' + r.problems.join(' ／ '));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'cap-wired' }
  },
  {
    pin: 'BD 承载探针扫不到（那一发改了措辞或搬走了）→ 单独说话并给原文',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("const said = pagePetSayFrom('diagnose', '体检：' + line, DOCTOR_SAY_MS, '', '', '', PET_BUBBLE_DOCTOR_MAX);",
        "pagePetSay('体检：' + line, DOCTOR_SAY_MS);");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('探针扫不到却打印 ' + r.stats.bubble + '（分档没钉住就是空尺）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面承载维有 1 处对不上盘上的字' }
  },
  {
    // 批次 396 / 队列 #193（B 档落地）：`doctor-cap` 没进表之前，「分档」这件事只活在 `cap` 那一枚的
    // 变量名里 —— 把医生档常量删掉、调用点退回通用档，`cap`／`cap-wired` 两枚照旧绿（§5「判据自指」）。
    // 这一格钉的是"医生档那一枚真在射程里"：常量换成读自环境，`doctor-cap` 必须单独红并点名。
    pin: 'BD-3 医生档那枚常量挪走（换成读自环境）→ doctor-cap 单独红，不许整维照旧绿（#193 落地）',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("  const PET_BUBBLE_DOCTOR_MAX = 78;",
        "  const PET_BUBBLE_DOCTOR_MAX = Number(process.env.OMITONE_DOC_CAP) || 78;");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('档位常量挪走了却打印 ' + r.stats.bubble + '（这一枚没进射程就是死行）');
      if (String(r.problems.join(' ')).indexOf('doctor-cap') < 0) extra.push('没点名是哪一枚探针扫不到：' + r.problems.join(' ／ '));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'doctor-cap' }
  },
  {
    // 批次 396 / 队列 #193：分档之后「屏幕上这句有多长」不再由一枚常数解释 ——
    // 取证格若不再逐句覆写，现场只能看到字符数、分不清「压根没分档」与「档被改小」，两种坏法同形。
    // 这一格钉的就是"那一行真在射程里"：删掉它，`say-cap` 单独红并点名。
    pin: 'BD-4 生效档位不再覆写进取证格（只写 sayLine）→ say-cap 单独红（档位读不回等于没分档）',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("      pagePet.host.dataset.sayCap = String(petBubbleCap(max));\n", '');
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('取证格删了却打印 ' + r.stats.bubble + '（档位读不回这一格必须认得出）');
      if (String(r.problems.join(' ')).indexOf('say-cap') < 0) extra.push('没点名是哪一枚探针扫不到：' + r.problems.join(' ／ '));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'say-cap' }
  },
  {
    // 批次 393 / 队列 #193：`ask-cap` 没进表之前，这一发改的是那一枚常量的**值**，整维照旧绿。
    // 这一格钉的是"这一枚真在射程里"：把写死的 280 换成读自环境，`ask-cap` 必须单独红并点名。
    pin: 'BD-2 问模型的 280 封顶挪走（换成读自环境）→ ask-cap 单独红并点名，不许整维照旧绿',
    run: function () {
      var i = baseInput();
      i.bubbleSrc = BASE_BUBBLE_SRC.replace("  const DOCTOR_ASK_MAX_CHARS = 280;",
        "  const DOCTOR_ASK_MAX_CHARS = Number(process.env.OMITONE_ASK_CAP) || 280;");
      var r = evaluate(i);
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('封顶挪走了却打印 ' + r.stats.bubble + '（这一枚没进射程就是死行）');
      if (String(r.problems.join(' ')).indexOf('ask-cap') < 0) extra.push('没点名是哪一枚探针扫不到：' + r.problems.join(' ／ '));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'ask-cap' }
  },
  {
    pin: 'BE content.js 整份读不到 → 单独说话（不许读成「页面侧本来就没话说」）',
    run: function () {
      var r = evaluate(baseInput({ bubbleSrc: null }));
      var extra = [];
      if (r.stats.bubble !== 'no-source') extra.push('源码缺了却打印 ' + r.stats.bubble + '（与"探针扫不到"不是一格）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '读不到 `content.js`' }
  },
  {
    pin: 'BF 承载那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    run: function () {
      var r = evaluate(baseInput({ bubbleProof: [] }));
      var extra = [];
      if (r.stats.bubble !== 'unreadable') extra.push('表空却打印 ' + r.stats.bubble);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '页面承载维那张表是空的' }
  },
  {
    pin: 'BG 出路覆盖维正控：表里两枚出路在手册与 advice 两边都逐字扫到 → 不报（批次 383）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var r = evaluate(baseInput({ rules: rules, coverProof: COVER_FIX.slice(), manualText: COVER_MANUAL }));
      var extra = [];
      if (r.stats.cover !== 'covered') extra.push('正控却打印 ' + r.stats.cover);
      if (r.stats.coverRows !== 2) extra.push('表枚数打印 ' + r.stats.coverRows + '（应为 2）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'BH advice 漏掉手册教的那条出路 → 点名漏了哪一条（#189 的形状）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE_SHORT; });
      var r = evaluate(baseInput({ rules: rules, coverProof: COVER_FIX.slice(), manualText: COVER_MANUAL }));
      var extra = [];
      if (r.stats.cover !== 'missing') extra.push('漏出路却打印 ' + r.stats.cover);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '漏了手册教过的出路' }
  },
  {
    pin: 'BI 手册那一句被改写 → 单独说话（不许读成「advice 写了就行」）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var r = evaluate(baseInput({ rules: rules, coverProof: COVER_FIX.slice(), manualText: COVER_MANUAL_MOVED }));
      var extra = [];
      if (r.stats.cover !== 'doc-moved') extra.push('手册搬走却打印 ' + r.stats.cover);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '在 `docs/manual.html` 里逐字扫不到' }
  },
  {
    pin: 'BJ 表里点名的那一型在规则表里没了（改名/删除）→ 单独说话（不许读成通过）',
    run: function () {
      var rows = [{ code: 'demo-no-such', remedy: '手动进下一门' }];
      var r = evaluate(baseInput({ coverProof: rows, manualText: COVER_MANUAL }));
      var extra = [];
      if (r.stats.cover !== 'no-rule') extra.push('规则缺失却打印 ' + r.stats.cover);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '在规则表里找不到' }
  },
  {
    pin: 'BK 出路那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    run: function () {
      var r = evaluate(baseInput({ coverProof: [], manualText: COVER_MANUAL }));
      var extra = [];
      if (r.stats.cover !== 'unreadable') extra.push('表空却打印 ' + r.stats.cover);
      if (r.stats.coverRows !== 0) extra.push('表空却把枚数印成 ' + r.stats.coverRows);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '出路覆盖那张表是空的' }
  },
  {
    pin: 'BL 手册整份读不到 → 单独说话（不许读成「手册没教，所以 advice 不用写」）',
    run: function () {
      var r = evaluate(baseInput({ coverProof: COVER_FIX.slice(), manualText: null }));
      var extra = [];
      if (r.stats.cover !== 'no-doc') extra.push('手册读不到却打印 ' + r.stats.cover);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '读不到 `docs/manual.html`' }
  },
  {
    pin: 'BL-2 手册短语还在、整句被改写 → 单独说话（`manualLine` 是第二把钉子，不许被 `doc-moved` 顶掉）（批次 391）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var r = evaluate(baseInput({ rules: rules, coverProof: COVER_FIX.slice(), manualText: COVER_MANUAL_REWRITTEN }));
      var extra = [];
      if (r.stats.cover !== 'doc-rewritten') extra.push('整句改写却打印 ' + r.stats.cover + '（`doc-moved` 看不见这一族）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '所在的那一整句已被改写' }
  },
  {
    pin: 'BL-3 表里那一行没写手册原句 → 单独说话并点名（抹掉锚栏比改写手册更安静，不许读成「锚过了」）（批次 391）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var rows = COVER_FIX.map(function (x) { return { code: x.code, remedy: x.remedy }; });
      var r = evaluate(baseInput({ rules: rules, coverProof: rows, manualText: COVER_MANUAL }));
      var extra = [];
      if (r.stats.cover !== 'no-anchor') extra.push('锚栏被抹却打印 ' + r.stats.cover);
      // 射程分母与判定无关：这一格表照样点名 1 型，不许跟着判定一起塌成 0。
      if (r.stats.coverTypes !== 1) extra.push('射程型数印成 ' + r.stats.coverTypes + '（夹具应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '没写 `manualLine`' }
  },
  {
    pin: 'BL-4 手册整份读不到时射程分母照印（读不出≠没覆盖：这一格钉的是数与判定各自说话）（批次 391）',
    run: function () {
      var r = evaluate(baseInput({ coverProof: COVER_FIX.slice(), manualText: null }));
      var extra = [];
      if (r.stats.cover !== 'no-doc') extra.push('手册读不到却打印 ' + r.stats.cover);
      if (r.stats.coverTypes !== 1) extra.push('读不到手册却把射程印成 ' + r.stats.coverTypes + ' 型（表明明点名 1 型）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '读不到 `docs/manual.html`' }
  },
  {
    pin: 'BM hint 出路维正控：一行不点名开关、一行点名且出路真读它 → 不报，射程印 1（批次 384）',
    run: function () {
      var r = evaluate(baseInput());
      var extra = [];
      if (r.stats.hint !== 'covered') extra.push('正控却打印 ' + r.stats.hint);
      if (r.stats.hintScoped !== 1) extra.push('点名开关的行数报 ' + r.stats.hintScoped + '（夹具应 1：另一行没点名，要看得见它退出了射程）');
      if (r.stats.hintOk !== 1) extra.push('出路真读到开关的行数报 ' + r.stats.hintOk + '（夹具应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'BN hint 点名那枚开关而出路一个字都不读它 → 点名假出路（#190 现场形状）',
    run: function () {
      var r = evaluate(baseInput({ hintProof: [{
        key: 'demo-false', where: 'h.js', needle: '想重刷就去设置里开「已完成任务重学」',
        names: '已完成任务重学', configKey: 'restudy',
        path: [{ file: 'h.js', marker: '_isGivenUp: function' }], says: '夹具：出路只在那枚函数体里'
      }] }));
      var extra = [];
      if (r.stats.hint !== 'false-way') extra.push('假出路却打印 ' + r.stats.hint);
      if (r.stats.hintOk !== 0) extra.push('没有任何一行核得过却把正控数印成 ' + r.stats.hintOk);
      var joined = r.problems.join(' ');
      if (joined.indexOf('configs.restudy') < 0 || joined.indexOf('命中 0 次') < 0) {
        extra.push('红话里没把"那条路读了几次开关"这个数印出来，等于只说不对不说凭什么：' + joined.slice(0, 80));
      }
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '把开关写成了立刻放行的出路' }
  },
  {
    pin: 'BO hint 那句被改写或搬走（needle 逐字扫不到）→ 单独说话（不许读成「这条提示不存在，所以没假话」）',
    run: function () {
      var r = evaluate(baseInput({ hintSrc: { 'h.js': 'var moved = 1;' }, hintRawSrc: { 'h.js': 'var moved = 1;' } }));
      var extra = [];
      if (r.stats.hint !== 'rot') extra.push('表对不上盘却打印 ' + r.stats.hint + '（与"整份读不到"不是一格）');
      if (r.problems.join(' ').indexOf('h.js') < 0) extra.push('没点名扫不到的是哪一份文件');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '抄的表对不上盘' }
  },
  {
    pin: 'BP 出路那一头的函数体取不出（方法改名或整发删了）→ 单独说话（不许拿整份文件顶班）',
    run: function () {
      var r = evaluate(baseInput({ hintProof: [{
        key: 'demo-nobody', where: 'h.js', needle: '想重刷就去设置里开「已完成任务重学」',
        names: '已完成任务重学', configKey: 'restudy',
        path: [{ file: 'h.js', marker: '_isGivenUpRenamed: function' }], says: '夹具：出路那一枚改了名'
      }] }));
      var extra = [];
      if (r.stats.hint !== 'no-body') extra.push('函数体取不出却打印 ' + r.stats.hint + '（与"扫不到那句提示"不是一格）');
      if (r.problems.join(' ').indexOf('_isGivenUpRenamed') < 0) extra.push('没点名是哪一枚函数体读不回');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '取不出"放行那本账"的函数体' }
  },
  {
    pin: 'BQ hint 那张表被清空 → 单独说话（不许把"没行可判"读成通过）',
    run: function () {
      var r = evaluate(baseInput({ hintProof: [] }));
      var extra = [];
      if (r.stats.hint !== 'unreadable') extra.push('表空却打印 ' + r.stats.hint);
      if (r.stats.hintRows !== 0) extra.push('表空却把行数印成 ' + r.stats.hintRows);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: 'hint 出路维那张表是空的' }
  },
  {
    pin: 'BR 取证面缺一份（剥注释与未剥两份只交回一份）→ 单独说话（不许拿在手的那一份冒充核过）',
    run: function () {
      var one = evaluate(baseInput({ hintRawSrc: null }));
      var none = evaluate(baseInput({ hintSrc: null, hintRawSrc: null }));
      var extra = [];
      if (one.stats.hint !== 'no-source') extra.push('只交回一份面却打印 ' + one.stats.hint);
      if (none.stats.hint !== 'no-source') extra.push('两份都没有却打印 ' + none.stats.hint);
      if (one.problems.join(' ').indexOf('至少有一份') < 0) extra.push('没说清缺的是哪一份面：' + one.problems.join(' ').slice(0, 80));
      return { fatal: one.fatal, problems: one.problems.concat(none.problems).concat(extra), stats: one.stats };
    },
    want: { fatal: false, count: 2, has: '读不到取证面' }
  },
  {
    pin: 'BS 注释里那句假话只有未剥面扫得到：raw 行走未剥面→点名，关掉 raw→当场报"扫不到"（两格各占各的）',
    run: function () {
      var asRaw = JSON.parse(JSON.stringify(BASE_HINT_PROOF));
      asRaw.push(JSON.parse(JSON.stringify(BASE_HINT_RAW_ROW)));
      var asCode = JSON.parse(JSON.stringify(BASE_HINT_PROOF));
      var row = JSON.parse(JSON.stringify(BASE_HINT_RAW_ROW));
      delete row.raw;
      asCode.push(row);
      var r1 = evaluate(baseInput({ hintProof: asRaw }));
      var r2 = evaluate(baseInput({ hintProof: asCode }));
      var extra = [];
      if (r1.stats.hint !== 'false-way') extra.push('注释那一行走未剥面应进射程并报红，实得 ' + r1.stats.hint);
      if (r2.stats.hint !== 'rot') extra.push('同一枚 needle 走剥注释面扫不到，应当场说"扫不到"而不是悄悄退出射程，实得 ' + r2.stats.hint);
      if (r1.stats.hintScoped !== 2) extra.push('注释那一行没算进射程：报 ' + r1.stats.hintScoped + '（应 2）');
      return { fatal: r1.fatal, problems: r1.problems.concat(r2.problems).concat(extra), stats: r1.stats };
    },
    want: { fatal: false, count: 2, has: '把开关写成了立刻放行的出路' }
  },
  {
    pin: 'BT 点名开关却同句否认它管用 → 不报并数进 hintDeny；把否认挪到下一句 → 照样红（绿控：不许一刀切禁掉开关名）',
    run: function () {
      var deny = "  var c = 'OMITONE_HINT_DENY 立刻恢复，弹窗「已完成任务重学」管不到这本账';\n";
      var rows = JSON.parse(JSON.stringify(BASE_HINT_PROOF));
      rows[0].needle = deny.match(/'([^']+)'/)[1];
      var ok = evaluate(baseInput({ hintSrc: { 'h.js': deny + BASE_HINT_CODE }, hintRawSrc: { 'h.js': deny + BASE_HINT_CODE } , hintProof: rows }));
      // 反脸：否认写在**下一句**，豁免不许跨句生效（同判据 12 的「豁免必须同句命中」）
      var split = "  var d = 'OMITONE_HINT_SPLIT 立刻恢复。弹窗「已完成任务重学」是另一码事';\n";
      var rows2 = JSON.parse(JSON.stringify(BASE_HINT_PROOF));
      rows2[0].needle = split.match(/'([^']+)'/)[1];
      var bad = evaluate(baseInput({ hintSrc: { 'h.js': split + BASE_HINT_CODE }, hintRawSrc: { 'h.js': split + BASE_HINT_CODE }, hintProof: rows2 }));
      var extra = [];
      if (ok.stats.hintDeny !== 1) extra.push('同句否认那一行没数进否认格：报 ' + ok.stats.hintDeny + '（应 1）');
      if (ok.stats.hintScoped !== 1) extra.push('否认那一行还占着射程：报 ' + ok.stats.hintScoped + '（应 1，只剩正控）');
      if (bad.stats.hintDeny !== 0) extra.push('否认挪到下一句却仍被认成豁免：报 ' + bad.stats.hintDeny);
      if (bad.stats.hint !== 'false-way') extra.push('跨句豁免挡不住，应报假出路，实得 ' + bad.stats.hint);
      return { fatal: ok.fatal, problems: ok.problems.concat(bad.problems).concat(extra), stats: ok.stats };
    },
    want: { fatal: false, count: 1, has: '把开关写成了立刻放行的出路' }
  },
  // ── 第三支（批次 404 / 队列 #207 裁 B）：散文说这枚开关**不需要** ⇒ 那条路必须**不读**它 ──
  // 老那一版 `hintDenies` 命中就 `return`（＝信一句），所以「弹窗那句是真话」与「弹窗改成假承诺」报同一句红、
  // 「那条路真开始读它」却一片绿。下面五格把这三向分别钉住，外加两枚边界（裸否认词过界、两族同时在场）。
  {
    pin: 'BU 第三支正控：散文把否认写在开关名**前面**（不用开 X）且那条路确实不读 → 不报，数进 hintDenyOk 而不是射程（批次 404 / #207）',
    run: function () {
      var line = "  var e = 'OMITONE_HINT_NOHEAD 不用开「已完成任务重学」这一枚';\n";
      var src = line + BASE_HINT_CODE;
      var r = evaluate(baseInput({
        hintProof: [{
          key: 'demo-deny-head', where: 'h.js',
          needle: line.match(/'([^']+)'/)[1], names: '已完成任务重学', configKey: 'restudy',
          path: [{ file: 'h.js', marker: '_isGivenUp: function' }], says: '夹具：出路体里没有那枚开关'
        }],
        hintSrc: { 'h.js': src }, hintRawSrc: { 'h.js': src }
      }));
      var extra = [];
      if (r.stats.hint !== 'covered') extra.push('第三支正控却打印 ' + r.stats.hint);
      if (r.stats.hintDeny !== 1) extra.push('名字前面的否认没被认出来：hintDeny 报 ' + r.stats.hintDeny + '（应 1）');
      if (r.stats.hintDenyOk !== 1) extra.push('否认行没核过就不许算数：hintDenyOk 报 ' + r.stats.hintDenyOk + '（应 1）');
      if (r.stats.hintScoped !== 0) extra.push('否认那一行还占着推荐支的射程：报 ' + r.stats.hintScoped + '（应 0）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'BV 第三支反脸：散文说不用开，出路那条路却在读这枚开关 → 当场红并印出命中数（话与代码分家）（批次 404 / #207）',
    run: function () {
      var line = "  var e = 'OMITONE_HINT_NOHEAD 不用开「已完成任务重学」这一枚';\n";
      var src = line + BASE_HINT_CODE;
      var r = evaluate(baseInput({
        hintProof: [{
          key: 'demo-deny-reads', where: 'h.js',
          needle: line.match(/'([^']+)'/)[1], names: '已完成任务重学', configKey: 'restudy',
          path: [{ file: 'h.js', marker: '' }], says: '夹具：整份里有一句 if (this.configs.restudy)'
        }],
        hintSrc: { 'h.js': src }, hintRawSrc: { 'h.js': src }
      }));
      var joined = r.problems.join(' ');
      var extra = [];
      if (r.stats.hint !== 'deny-broken') extra.push('否认却真读了应打印 deny-broken，实得 ' + r.stats.hint);
      if (r.stats.hintDenyOk !== 0) extra.push('没核过去却把 denyOk 印成 ' + r.stats.hintDenyOk);
      if (r.stats.hintDenyBad !== 1) extra.push('失信那一行没计数：hintDenyBad 报 ' + r.stats.hintDenyBad + '（应 1）');
      if (joined.indexOf('命中 1 次') < 0) extra.push('红话里没印出命中几枚，等于只说不对不说凭什么：' + joined.slice(0, 90));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '出路那条路却在读它' }
  },
  {
    pin: 'BW 第三支不是免死金牌：同一行把「不用开 X」改成「要开 X」（推荐）→ 掉进推荐支、reads=0 照样红（两向都分辨）（批次 404 / #207）',
    run: function () {
      var line = "  var f = 'OMITONE_HINT_FLIP 要开「已完成任务重学」才能补回来';\n";
      var src = line + BASE_HINT_CODE;
      var r = evaluate(baseInput({
        hintProof: [{
          key: 'demo-flip', where: 'h.js',
          needle: line.match(/'([^']+)'/)[1], names: '已完成任务重学', configKey: 'restudy',
          path: [{ file: 'h.js', marker: '_isGivenUp: function' }], says: '夹具：把开关写成出路却不读它'
        }],
        hintSrc: { 'h.js': src }, hintRawSrc: { 'h.js': src }
      }));
      var extra = [];
      if (r.stats.hint !== 'false-way') extra.push('改成推荐后应走推荐支报假出路，实得 ' + r.stats.hint);
      if (r.stats.hintDeny !== 0) extra.push('一句推荐被认成了否认（豁免过界）：hintDeny 报 ' + r.stats.hintDeny);
      if (r.stats.hintScoped !== 1) extra.push('推荐那一行没进射程：报 ' + r.stats.hintScoped + '（应 1）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '把开关写成了立刻放行的出路' }
  },
  {
    pin: 'BX 头部否认要**紧贴**开关名：「不必着急，开 X 就能补回来」是推荐，不许被半句外的裸「不必」读成否认（批次 404 / #207）',
    run: function () {
      var line = "  var g = 'OMITONE_HINT_TRAP 不必着急，开「已完成任务重学」就能补回来';\n";
      var src = line + BASE_HINT_CODE;
      var r = evaluate(baseInput({
        hintProof: [{
          key: 'demo-trap', where: 'h.js',
          needle: line.match(/'([^']+)'/)[1], names: '已完成任务重学', configKey: 'restudy',
          path: [{ file: 'h.js', marker: '_isGivenUp: function' }], says: '夹具：这是一句推荐，不是否认'
        }],
        hintSrc: { 'h.js': src }, hintRawSrc: { 'h.js': src }
      }));
      var extra = [];
      if (r.stats.hintDeny !== 0) extra.push('句读之外的裸否认词把推荐豁免掉了：hintDeny 报 ' + r.stats.hintDeny + '（应 0）');
      if (r.stats.hint !== 'false-way') extra.push('被豁免就没人核这句假出路了，应报 false-way，实得 ' + r.stats.hint);
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '把开关写成了立刻放行的出路' }
  },
  {
    pin: 'BY 两族同时在场各说各的：一行把不需要说成出路、一行把出路说成不需要 → 判定单占一格，谁都不顶掉谁（批次 404 / #207）',
    run: function () {
      var denyLine = "  var e = 'OMITONE_HINT_NOHEAD 不用开「已完成任务重学」这一枚';\n";
      var recLine = "  var f = 'OMITONE_HINT_FLIP 要开「已完成任务重学」才能补回来';\n";
      var src = denyLine + recLine + BASE_HINT_CODE;
      var r = evaluate(baseInput({
        hintProof: [
          {
            key: 'demo-both-deny', where: 'h.js', needle: denyLine.match(/'([^']+)'/)[1],
            names: '已完成任务重学', configKey: 'restudy',
            path: [{ file: 'h.js', marker: '' }], says: '夹具：说不用开却在读'
          },
          {
            key: 'demo-both-rec', where: 'h.js', needle: recLine.match(/'([^']+)'/)[1],
            names: '已完成任务重学', configKey: 'restudy',
            path: [{ file: 'h.js', marker: '_isGivenUp: function' }], says: '夹具：说开它却不读'
          }
        ],
        hintSrc: { 'h.js': src }, hintRawSrc: { 'h.js': src }
      }));
      var extra = [];
      if (r.stats.hint !== 'deny-broken+false-way') extra.push('两族同时红应单占一格，实得 ' + r.stats.hint);
      if (r.stats.hintDenyBad !== 1 || r.stats.hintScoped !== 1 || r.stats.hintOk !== 0) {
        extra.push('两族计数互相顶掉了：denyBad=' + r.stats.hintDenyBad + ' scoped=' + r.stats.hintScoped + ' ok=' + r.stats.hintOk);
      }
      var joined = r.problems.join(' ');
      if (joined.indexOf('demo-both-deny') < 0 || joined.indexOf('demo-both-rec') < 0) {
        extra.push('合并那一格只报一句、把另一族的名字吞了：' + joined.slice(0, 90));
      }
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '出路却在读它，另有' }
  },
  // ---- 批次 407 / 队列 #210（判断栏裁 C：按文件分派）：HTML 注释那一形占三格 ----
  {
    pin: 'BZ html 那一面认 `<!-- -->`：被注释包住的 needle 在剥注释取证面上读不回，raw 那一面照旧留着它（#210 的假在场形状）',
    run: function () {
      var rows = [{ key: 'demo-html', where: 'p.html', needle: '不用开「已完成任务重学」',
        names: '已完成任务重学', configKey: 'restudy', path: [{ file: 'p.html', marker: '' }], says: '夹具' }];
      var src = '<div><!-- <b>不用开「已完成任务重学」</b> --></div>\n<p>真的那句在场</p>\n';
      var face = hintSrcFrom([{ f: 'p.html', src: src }], rows, false);
      var rawFace = hintSrcFrom([{ f: 'p.html', src: src }], rows, true);
      var problems = [];
      if (String(face['p.html'] || '').indexOf('不用开「已完成任务重学」') >= 0) {
        problems.push('注释里那句在剥后文本上还看得见 ⇒ HTML 注释没进掩码，假在场照旧过关');
      }
      if (String(face['p.html'] || '').indexOf('真的那句在场') < 0) {
        problems.push('注释之外的活文本被顺带吞了（过度遮蔽会把真 needle 读成不存在）');
      }
      if (String(rawFace['p.html'] || '').indexOf('不用开「已完成任务重学」') < 0) {
        problems.push('raw 那一面也被剥了 ⇒ 表里 `raw:true` 那一行（注释本身就是被核对象）的取证面被这一维改掉');
      }
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CA 分派不是全局：同一串写成 `.js` 时 `<!--` 照旧是普通字符，而引号（属性值）里的那一枚两边都不开注释（批次 407 / #210）',
    run: function () {
      var src = '<b>裸注释<!-- 藏起来的一句 --></b>\n<span attr="<!-- 引号里的一枚 -->">活的</span>\n';
      var mJs = commentMask(src, kindOf('x.js')), mHtml = commentMask(src, kindOf('x.htm'));
      var keptJs = '', keptHtml = '';
      for (var i = 0; i < src.length; i++) {
        if (!mJs[i]) keptJs += src[i];
        if (!mHtml[i]) keptHtml += src[i];
      }
      var problems = [];
      if (keptJs.indexOf('藏起来的一句') < 0) {
        problems.push('.js 那一路把 `<!--` 当注释剥掉了 ⇒ 分派失效，历轮钉在 JS 面上的读数会被这一维顺带翻掉');
      }
      if (keptHtml.indexOf('藏起来的一句') >= 0) {
        problems.push('.htm 那一路没剥 HTML 注释 ⇒ 这一形仍然读成"在场"');
      }
      if (keptHtml.indexOf('引号里的一枚') < 0 || keptJs.indexOf('引号里的一枚') < 0) {
        problems.push('引号内的 `<!--` 被当成注释起点（HTML 那一支必须排在字面量之后，属性值不许误吞）');
      }
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CB 没闭合的 `<!--` 一路遮到文件尾（宁可多遮，少遮等于把注释读成在场）；同一路仍认 `/* */`（`<style>` 那一块）（批次 407 / #210）',
    run: function () {
      var src1 = '<div><!-- 没关的一句\n<p>后面的活文本</p>\n';
      var m1 = commentMask(src1, 'html'), kept1 = '';
      for (var i = 0; i < src1.length; i++) if (!m1[i]) kept1 += src1[i];
      var src2 = '<style>/* 块注释里的一句 */</style>\n<i>活的</i>\n';
      var m2 = commentMask(src2, 'html'), kept2 = '';
      for (var j = 0; j < src2.length; j++) if (!m2[j]) kept2 += src2[j];
      var problems = [];
      if (kept1.indexOf('后面的活文本') >= 0) problems.push('未闭合的 `<!--` 只遮到行尾 ⇒ 真形状（注释跨过好几行）漏掉');
      if (kept1.indexOf('<div>') < 0) problems.push('注释之前的文本也被吞了（起点写歪）');
      if (kept2.indexOf('块注释里的一句') >= 0) problems.push('html 那一路丢了 JS 块注释支 ⇒ `<style>` 里的旧说法重新变成在场证据（倒退到 #210 之前）');
      if (kept2.indexOf('活的') < 0) problems.push('块注释之外的活文本被吞');
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CC 另两路取证面（giveup／landing）也吃同一枚分派：写在 `.html` 注释里的旧说法不许再被读成在场，而 `.js` 那一路一字不动（批次 407 / #210）',
    run: function () {
      var src = '<p><!-- 注释里的那一句 --></p><p>活的</p>\n';
      var g = giveupSrcFrom([{ f: 'q.html', src: src }], [{ key: 'demo-g', where: 'q.html' }]);
      var l = landingSrcFrom([{ f: 'q.html', src: src }], [{ key: 'demo-l', probes: [{ where: 'q.html' }] }]);
      var gj = giveupSrcFrom([{ f: 'q.js', src: src }], [{ key: 'demo-g', where: 'q.js' }]);
      var problems = [];
      if (String(g['q.html'] || '').indexOf('注释里的那一句') >= 0) problems.push('giveup 那一路没分派（口径只补在了 hint 上，下一枚 html 探针照旧踩）');
      if (String(l['q.html'] || '').indexOf('注释里的那一句') >= 0) problems.push('landing 那一路没分派（同上）');
      if (String(g['q.html'] || '').indexOf('活的') < 0 || String(l['q.html'] || '').indexOf('活的') < 0) problems.push('注释外的活文本被吞（过度遮蔽）');
      if (String(gj['q.js'] || '').indexOf('注释里的那一句') < 0) problems.push('.js 那一路被 HTML 注释支波及（分派写成了全局）');
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CD 发日志名那一面同样吃分派：`.html` 里被 `<!-- -->` 包住的 `emitRuntimeLog` 不算发过，`.js` 里同一串仍按 JS 口径算发过（批次 407 / #210）',
    run: function () {
      var oneLine = "emitRuntimeLog('warn', 'cd fired once')";
      var h = emitNameTexts([{ f: 'p.html', src: '<!-- ' + oneLine + ' -->\n' }]);
      var j = emitNameTexts([{ f: 'p.js', src: '<!-- ' + oneLine + ' -->\n' }]);
      var problems = [];
      if (h.texts.indexOf('cd fired once') >= 0) problems.push('.html 那一路没分派：注释里的调用点被读成"发过"（假在场）');
      if (j.texts.indexOf('cd fired once') < 0) problems.push('.js 那一路被 HTML 注释支波及（分派写成了全局，JS 面读数被顺带翻）');
      if (h.sites !== 0 || j.sites !== 1) problems.push('调用点计数跟着掩码跑偏：html sites=' + h.sites + '（要 0）／js sites=' + j.sites + '（要 1）');
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CE 判据 12 的字样面吃剥注释：`.html` 里被 `<!-- -->` 包住的按钮字样必须算扫不到，同一份里注释外的活字样不许被吞（批次 409 / #212 的假在场那一形）',
    run: function () {
      var label = '效率模式';
      var hidden = uiHaystack([
        { f: 'a.html', src: '<div><!-- <b>' + label + '</b> --></div>\n' },
        { f: 'b.js', src: 'var x = 1;\n' },
        { f: 'c.html', src: '<p>无关的一句</p>\n' }
      ]);
      var live = uiHaystack([
        { f: 'a.html', src: '<div><b>' + label + '</b></div>\n<p><!-- 别的注释 --></p>\n' },
        { f: 'b.js', src: 'var x = 1; // ' + label + ' 写在行注释里\n' },
        { f: 'c.html', src: '<p>无关的一句</p>\n' }
      ]);
      var problems = [];
      if (hidden.text.indexOf(label) >= 0) problems.push('HTML 注释里的字样仍留在面上 ⇒ 按钮一被注释掉这一维就哑（正是 #212 那张脸）');
      if (live.text.indexOf(label) < 0) problems.push('注释之外的活字样被吞了（过度遮蔽会把真在场读成缺席）');
      if (live.text.indexOf('别的注释') >= 0) problems.push('同一份里另一枚 HTML 注释没被剥 ⇒ 逐份掩码没生效');
      if (!(hidden.stripped > 0 && live.stripped > 0)) {
        problems.push('stripped 证人报 ' + hidden.stripped + ' / ' + live.stripped + ' ⇒ 拼接面压根没吃掩码，接了等于没接');
      }
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CF html 那一路不认 `//`：正文里 `edge://…` 后面那枚可见字样必须留在面上、也不许一路遮到文件尾；同一串写成 `.js` 时行注释照旧（批次 409 / #212 判据 A）',
    run: function () {
      var src = '<p>顺手去 <code>edge://settings/system</code> 看一眼<b>效率模式</b>：\n<span>下一行仍然活</span>\n';
      var mh = commentMask(src, 'html'), mj = commentMask(src, 'js');
      var kh = '', kj = '';
      for (var i = 0; i < src.length; i++) { if (!mh[i]) kh += src.charAt(i); if (!mj[i]) kj += src.charAt(i); }
      var problems = [];
      if (kh.indexOf('效率模式') < 0) problems.push('HTML 正文里的 `//` 被当行注释，连同一行的可见字样一起吃掉 ⇒ 真在场读成缺席、凭空假红');
      if (kh.indexOf('下一行仍然活') < 0) problems.push('`//` 在 html 那一路遮到了文件尾（比遮到行尾更坏）');
      if (kj.indexOf('效率模式') >= 0) problems.push('.js 那一路不再认 `//` 行注释 ⇒ 分派塌成全局，历轮钉在 JS 面上的读数被顺带翻掉');
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CG 真仓三面：剥注释之后被引的界面字样仍全部扫得到，手册 `edge://settings` 那一行的「效率模式」还在面上，且字样面真剥掉 3000 字以上（证人脸：接了掩码不等于掩码在空转）（批次 409 / #212）',
    run: function () {
      var inp = realInput();
      var r = evaluate(inp);
      var problems = [];
      var q = (r.problems || []).filter(function (p) { return /界面字样/.test(p); });
      if (q.length) problems.push('真仓字样维今天红 ' + q.length + ' 条：' + q[0].slice(0, 120));
      if (String(inp.uiText || '').indexOf('效率模式') < 0) problems.push('手册里 `edge://settings/system` 那一行的「效率模式」不在面上 ⇒ `//` 那一支又回来咬活文本了');
      if (!(inp.uiStripped > 3000)) problems.push('字样面只剥掉 ' + inp.uiStripped + ' 字（要 > 3000）⇒ 掩码像在空转');
      return { fatal: false, problems: problems, stats: {} };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CH 判据 17 的对照面吃剥注释：出路那句被 `<!-- -->` 包住必须红 `doc-commented`，同一份里注释外的活句不许被吞（批次 413 / #216 的假在场那一形）',
    run: function () {
      var hidden = manualFace('<p>夹具手册别的正文</p>\n<!-- ' + COVER_MANUAL + ' -->\n');
      var live = manualFace('<p>' + COVER_MANUAL + '</p>\n<!-- 别的注释 -->\n');
      var extra = [];
      if (hidden.visible.indexOf(COVER_LINE) >= 0) extra.push('注释里的出路句仍留在对照面上 ⇒ 那句一被注释掉这一维就哑（正是 #216 那张脸）');
      if (live.visible.indexOf(COVER_LINE) < 0) extra.push('注释之外的活句被吞了（过度遮蔽 ⇒ 真在场读成缺席、凭空假红）');
      if (live.visible.indexOf('别的注释') >= 0) extra.push('同一份里另一枚注释没被剥 ⇒ 对照面压根没吃掩码');
      if (!(hidden.stripped > 0 && live.stripped > 0)) extra.push('stripped 证人报 ' + hidden.stripped + ' / ' + live.stripped + ' ⇒ 掩码在空转');
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var r = evaluate(baseInput({
        rules: rules, coverProof: COVER_FIX.slice(),
        manualText: hidden.visible, manualTextRaw: hidden.raw, manualStripped: hidden.stripped
      }));
      if (r.stats.cover !== 'doc-commented') extra.push('注释里的出路却打印 ' + r.stats.cover +
        '（不许塌进 `doc-moved`：那格的处置是"手册那句被搬走了"，方向相反）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '只活在 `docs/manual.html` 的注释里' }
  },
  {
    pin: 'CI 剥面为空而原文非空 → 红 `doc-invisible`（整页出路都在注释里，不许塌进 `no-doc`：那格的处置是去找文件）（批次 413 / #216）',
    run: function () {
      var hidden = manualFace('<!--\n' + COVER_MANUAL + '\n<p>整页都在注释里</p>\n-->');
      var extra = [];
      if (hidden.visible.indexOf('整页都在注释里') >= 0) extra.push('夹具没能把整页藏进注释 ⇒ 这一格测不到东西');
      var r = evaluate(baseInput({
        coverProof: COVER_FIX.slice(),
        manualText: '', manualTextRaw: hidden.raw, manualStripped: hidden.stripped
      }));
      if (r.stats.cover !== 'doc-invisible') extra.push('正文全被注释盖住却打印 ' + r.stats.cover);
      // 射程分母与判定无关（同 BL-4）：读不出对照面也不许把「表点名 1 型」一起塌成 0。
      if (r.stats.coverTypes !== 1) extra.push('读不出对照面却把射程印成 ' + r.stats.coverTypes + ' 型（表明明点名 1 型）');
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    want: { fatal: false, count: 1, has: '剥完注释剩 0 字' }
  },
  {
    pin: 'CJ 只交剥面不交原文 → 红 `no-raw-face`（接线断在注释维这一手，不许照旧读成 covered；带原文那一发必须照旧 covered）（批次 413 / #216）',
    run: function () {
      var rules = JSON.parse(JSON.stringify(BASE_RULES));
      rules.forEach(function (r) { if (r.code === 'demo2') r.advice = COVER_ADVICE; });
      var r = evaluate(baseInput({
        rules: rules, coverProof: COVER_FIX.slice(),
        manualText: COVER_MANUAL, manualTextRaw: null
      }));
      var extra = [];
      if (r.stats.cover !== 'no-raw-face') extra.push('原文面没交回却打印 ' + r.stats.cover + '（假在场那一形没人守了）');
      var okR = evaluate(baseInput({ rules: rules, coverProof: COVER_FIX.slice(), manualText: COVER_MANUAL }));
      if (okR.stats.cover !== 'covered') extra.push('同一发只把原文面接回来就该 covered，实得 ' + okR.stats.cover);
      if (okR.problems.length) extra.push('正控那一发多报 ' + okR.problems.length + ' 条：' + String(okR.problems[0]).slice(0, 90));
      return { fatal: r.fatal, problems: r.problems.concat(extra), stats: r.stats };
    },
    // 点名串只认判据分支自己那句红话，不认「原文面没交」：下面 extra 那句 fallback 共用这四个字，
    // 拿它当串 ⇒ 摘掉判据分支后 extra 照样把这一格喂绿 —— 新格子自己踩了判据自指那一族（刀③ 量到的形状）。
    want: { fatal: false, count: 1, has: '`manualTextRaw` 不是字符串' }
  },
  {
    pin: 'CK 真仓判据 17 那一面：对照面真剥掉 900 字以上、表里每枚出路在剥面仍逐字扫得到，且原文面由盘上独立复量（证人住在尺外）（批次 413 / #216）',
    run: function () {
      var inp = realInput();
      var r = evaluate(inp);
      var extra = [];
      var disk = '';
      try { disk = fs.readFileSync(MANUAL, 'utf8'); } catch (err) { disk = ''; }
      if (!disk.length) return { fatal: true, problems: ['盘上手册整份读不到 —— 这一格的证人没了，不许读成通过'], stats: r.stats };
      if (inp.manualTextRaw !== disk) extra.push('尺交的原文面与盘上独立读回的那一份不等（尺 ' +
        String(inp.manualTextRaw).length + ' 字 / 盘 ' + disk.length + ' 字）⇒ 接线换了源');
      if (!(inp.manualStripped > 900)) extra.push('对照面只剥掉 ' + inp.manualStripped + ' 字（要 > 900）⇒ 掩码像在空转，接了等于没接');
      if (inp.manualText.length >= disk.length) extra.push('剥面 ' + inp.manualText.length + ' 字不比原文 ' +
        disk.length + ' 字短 ⇒ 17 还在吃原文');
      var miss = [];
      (inp.coverProof || []).forEach(function (row) {
        if (!row) return;
        if (row.remedy && inp.manualText.indexOf(row.remedy) < 0) miss.push(row.code + '「' + row.remedy + '」');
        if (row.manualLine && inp.manualText.indexOf(row.manualLine) < 0) miss.push(row.code + '（整句）');
      });
      if (miss.length) extra.push('盘上真跑：表里的出路在剥面扫不到 ' + miss.join(' ／ '));
      if (r.stats.cover !== 'covered') extra.push('真仓出路覆盖维打印 ' + r.stats.cover + '（今天应 covered）');
      var q = (r.problems || []).filter(function (p) { return /出路覆盖维/.test(String(p)); });
      if (q.length) extra.push('真仓出路覆盖维今天红 ' + q.length + ' 条：' + String(q[0]).slice(0, 120));
      return { fatal: false, problems: extra, stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CL 后台那枚包装器 `submitWatchdogLog` 也算发过：只由它发出的名字必须针得住（承重：摘掉这一支，交卷看护那一族 14 枚针当场全红）（批次 512 / 队列 #323）',
    run: function () {
      var src = "submitWatchdogLog('warn', 'cl wrapper fired', {a:1});";
      var e = emitNameTexts([{ f: 'bg.js', src: src }]);
      var extra = [];
      if (e.texts.indexOf('cl wrapper fired') < 0) {
        extra.push('包装器那一支没被收进真源（texts 读不回那一枚名字）—— 后台那一族的针写不进表，正是 #323 那半截账');
      }
      if (e.sites !== 1) extra.push('包装器调用点没数进 sites：实得 ' + e.sites + '（要 1）');
      var i = baseInput({ srcs: BASE_SRC.concat([{ f: 'bg.js', src: src }]) });
      i.rules[0].needles = ['cl wrapper fired'];
      var r = evaluate(i);
      if (r.problems.length) extra.push('只由包装器发出的名字仍被判成没发过：' + String(r.problems[0]).slice(0, 120));
      return { fatal: r.fatal, problems: extra, stats: r.stats };
    },
    want: { fatal: false, count: 0 }
  },
  {
    pin: 'CM 第三枚只吃「名字那一格」这一条窄口径：同一形状挂在别的调用（`noteSubmitGuard`）上仍算没发过（批次 512 的假在场那一形）',
    run: function () {
      var i = baseInput({ srcs: BASE_SRC.concat([{ f: 'bg.js', src: "noteSubmitGuard('warn', 'cm other call');" }]) });
      i.rules[0].needles = ['cm other call'];
      return evaluate(i);
    },
    want: { fatal: false, count: 1, has: 'needle「cm other call」' }
  }
];

function selftest() {
  var failed = 0;
  CELLS.forEach(function (c) {
    var got = null, err = null;
    try { got = c.run(); } catch (e) { err = e; }
    if (err) {
      console.log('[FAIL] ' + c.pin + ' → 跑挂了: ' + err.message);
      failed++;
      return;
    }
    var ok = !!got.fatal === !!c.want.fatal;
    if (ok && c.want.count !== undefined && got.problems.length !== c.want.count) {
      ok = false;
      failed++;                      // ⚠️ 这里以前漏了计数：[FAIL] 打印了、退出码照样 0
      console.log('[FAIL] ' + c.pin + ' → 期望 ' + c.want.count + ' 条，实得 ' + got.problems.length +
        ' 条：' + got.problems.join(' / '));
      return;
    }
    if (ok && c.want.has && !got.problems.some(function (p) { return p.indexOf(c.want.has) !== -1; })) {
      ok = false;
      failed++;                      // 同上：点名没点到的那一格也不许悄悄算过
      console.log('[FAIL] ' + c.pin + ' → 没有点名「' + c.want.has + '」：' + got.problems.join(' / '));
      return;
    }
    if (ok) console.log('[ok]   ' + c.pin);
    else failed++;
  });

  // 真仓库那一格：红了整轮就不算过
  var real = evaluate(realInput());
  if (real.fatal || real.problems.length) {
    failed++;
    console.log('[FAIL] 真仓库 → ' + (real.problems.join('\n      ') || 'FATAL'));
  } else {
    console.log('[ok]   真仓库（' + real.stats.rules + ' 条规则 / ' + real.stats.needles + ' 条 needle / ' +
      real.stats.progress + ' 条推进字样 / 发日志的调用点 ' + real.stats.sites + ' 处，字面量 ' +
      real.stats.texts + ' 段 / 一族 ' + real.stats.family + ' 个名字有针 ' + real.stats.familyOk + ' 个）');
  }
  console.log('对照格数: ' + CELLS.length + '（另有真仓库 1 格）' + (failed ? '，未通过 ' + failed + ' 格' : ''));
  return failed ? 1 : 0;
}

if (require.main === module) {
  var argv = process.argv;
  var code = argv.indexOf('--selftest') >= 0 ? selftest()
    : (argv.indexOf('--dump') >= 0 ? dump() : audit());
  process.exit(code);
}

module.exports = {
  sourceFiles: sourceFiles,
  commentMask: commentMask,
  kindOf: kindOf,
  emitNameTexts: emitNameTexts,
  uiActionsFrom: uiActionsFrom,
  manualFace: manualFace,
  labelsFrom: labelsFrom,
  reLiteral: reLiteral,
  minSpeakFrom: minSpeakFrom,
  evaluate: evaluate,
  realInput: realInput,
  GIVEUP_STORE_PROOF: GIVEUP_STORE_PROOF,
  PAGE_LANDING_PROOF: PAGE_LANDING_PROOF,
  landingSrcFrom: landingSrcFrom,
  PAGE_SPEAK_PROOF: PAGE_SPEAK_PROOF,
  REMEDY_COVER: REMEDY_COVER,
  COVER_NOT_APPLICABLE: COVER_NOT_APPLICABLE,
  HINT_RELEASE_PROOF: HINT_RELEASE_PROOF,
  hintSrcFrom: hintSrcFrom,
  BUBBLE_BODIES: BUBBLE_BODIES,
  bubbleBodyOf: bubbleBodyOf,
  bubbleSrcFrom: bubbleSrcFrom,
  CELLS: CELLS
};
