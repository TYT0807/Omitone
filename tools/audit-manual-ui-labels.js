#!/usr/bin/env node
/* audit-manual-ui-labels.js —— 核「说明书教的界面字样」是否就是代码里真实会显示的那几个字。
 *
 * 为什么要这一条（2026-11-14，批次 56）：
 *   说明书图 3 画的是右下角状态面板，原来那四行写的是「运行中 / 当前任务：播放视频 /
 *   进度：2.1 节 / 共 8 节 / 最近事件：answer filled 10/10」—— 后两行**面板上根本没有**，
 *   第一行也不是面板会打的字（`task` 的兜底字面是「运行中」，但徽标那一格只会说
 *   正常运行 / 等待中 / 注意 / 异常运行）。弹窗那一格同理：源码注释自己就写着
 *   「写成『运行中』就是骗人」，真实字样是「已开启 / 未开启」。
 *   这类过期**一条测试都不会红**：界面照常工作，只有新手照说明书去认界面时
 *   被引到错方向（「我这儿写的不是这四个字，是不是坏了」）。
 *
 * 判据口径（**故意只做这几件事**，放宽就会误报）：
 *   ① 取值从**代码**读，不写死词表：`content.js` 的 `setStatusPanel` 里那份 `labels` 表
 *      + `popup/popup.js` 的 `runState.textContent = running ? … : …` 两个分支
 *      + `content.js` 的 `jobKindLabel` 那份表（面板第二行「执行任务：××」）。
 *      读不出来（锚点丢了 / 认出多处 / 值为空串）一律**报红**，不许当成"没东西要核"。
 *   ② 每个真实取值必须在 `docs/manual.html` 的**可见正文**里逐字出现。
 *      注释里、`<script>` / `<style>` 里出现的**不算**（用户看不见）；
 *      被行内标签加粗切开（`正常<b>运行</b>`）算出现，被块级标签切开（两个 `<p>`）不算。
 *   ③ 面板第二行会出现的**英文种类键**（从仲裁真源 `src/page/60-tasks-detect.js` 读
 *      `fromDom = 'x'` 与兜底 `|| 'other'`）必须在 `jobKindLabel` 里有中文取值。
 *      少一个键 = 那一格直接打英文原词（`vote` 漏了三周，说明书连它长什么样都写不出）。
 *   ④ 弹窗里**每一枚开关的名字**（2026-11-19 批次 129 新接的一族）：从
 *      `popup/popup.html` 读「`<label for="K">文案</label>` 且页面里有 `id="K"` 且
 *      `role="switch"`」的那些配对 —— 只有开关，输入框 / 下拉不在这儿（它们的文案不是
 *      会显示的状态字）。用户问「哪一枚是不重学已完成的」时，说明书里必须找得到界面那行原话；
 *      以前只核了 9 枚，另外 11 枚（含 restudy「已完成任务重学」）**说明书一个字都没教**，
 *      而且这一族的键是"界面有、文档没有"，一条测试都不会红。
 *   ⑤ **白名单里那几枚按钮的名字**（#211 新接的一族，见 `TAUGHT_BUTTON_IDS`）：
 *      只核登记过的那几枚 —— **故意不把弹窗里全部按钮都拉进来**：多数按钮（保存、关闭、
 *      重新加载那一族）不需要说明书教，全拉进来就是一条会误报的尺，而会误报的守卫和没有守卫
 *      一样害人（AGENTS §5）。代价是"新增要教的按钮要顺手把 id 写进白名单"，
 *      所以白名单为空 / 那一枚在弹窗里读不出来都**单独报红**，不许静默缩成"没有按钮要核"。
 *   ⑥ **医生卡片上那几枚按钮的字样**（2026-12-13 批次 375 沙盒量出来的一族）：真源是
 *      `popup/pet.js` 的 `DIAG_ACTION_LABEL`。现场读回来的是「去设置里补」，而
 *      `docs/manual.html` 教的是「打开 Key 那一格」—— 界面上**压根没有**这个名字，
 *      新手照说明书去找那枚按钮会找不到，而这一族以前一条尺都没盯过。
 *      锚必须带 ` = {`（只搜名字会命中使用处，表改名后红落在错的那一句上）。
 *
 * 不核什么：面板 `task` / `detail` 那两行的**动态句子**（章节切换中、附件数：N …）——
 *   它们是拼出来的整句，取值表形状一变就会误报，能核住的是「有哪几种字」。
 *
 * 用法：
 *   node tools/audit-manual-ui-labels.js            # 核真说明书，有问题退出 1
 *   node tools/audit-manual-ui-labels.js --json     # 同上，机器可读
 *   node tools/audit-manual-ui-labels.js --selftest # 十九格自证，不过退出 2
 */
'use strict';

var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var CONTENT_JS = 'content.js';
var POPUP_JS = 'popup/popup.js';
var POPUP_HTML = 'popup/popup.html';
var DETECT_JS = 'src/page/60-tasks-detect.js';
var PET_JS = 'popup/pet.js';   // 医生卡片上那两枚按钮的字样真源（批次 375）
var MANUAL = 'docs/manual.html';   // 消息里要出现它，用正斜杠写死，别让 Windows 反斜杠混进人读的那句话

// 弹窗里开关的**最少**数量（批次 129 量到 20 枚，分在五个分组）。
// 读出来远低于这个数 = 配对那一族认不出东西了，不是"开关变少了"—— 必须响。
var SWITCH_FLOOR = 8;

// 说明书**必须教到名字**的那几枚按钮（按 `popup/popup.html` 里的 id 点名）。
// 为什么要白名单而不是"全部按钮"：弹窗里还有 保存 / 关闭 / 重新加载 / 这一轮改用「乱选」继续 那一族，
// 它们不需要说明书逐枚教 —— 全拉进来会得到一条天天误报的尺，而会误报的守卫和没有守卫一样害人（AGENTS §5）。
// 新增要教的按钮时把 id 加进来，并在同一轮把名字写进 docs/manual.html（第 27 项会逐枚点名）。
var TAUGHT_BUTTON_IDS = ['listModels'];

// 医生按钮字样表的**最少**行数（批次 375 沙盒量到两种动作：reload / open-settings）。
// 只设下限不设等号：加第三种动作是正当改动，而那正当改动本身会带进一个新字样 ——
// 说明书必须教到它，这条闸靠「读出的行数」而不是「行数等于 2」来保证覆盖面。
// 读出来低于下限 = 表的形状认不出了，不是"按钮变少了"，必须响（口径同 SWITCH_FLOOR）。
var DIAG_ACTION_FLOOR = 2;

/* ---------------------------------------------------------------- 真值 */

/** 从 `function 名字(` 之后取到与之配对的右花括号，返回整段函数体（含最外层括号）。 */
function findFunctionBody(txt, name) {
  var sig = 'function ' + name + '(';
  var at = txt.indexOf(sig);
  if (at < 0) return { body: '', error: '没找到 function ' + name + '(' };
  if (txt.indexOf(sig, at + 1) >= 0) {
    return { body: '', error: 'function ' + name + '( 出现不止一处，取哪一份不确定' };
  }
  var open = txt.indexOf('{', at + sig.length);
  if (open < 0) return { body: '', error: 'function ' + name + ' 后面没有函数体' };
  var depth = 0, i = open;
  while (i < txt.length) {
    var ch = txt[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(txt, i, ch); continue; }
    if (ch === '/' && txt[i + 1] === '/') { i = skipLineComment(txt, i); continue; }
    if (ch === '/' && txt[i + 1] === '*') { i = skipBlockComment(txt, i); continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { body: txt.slice(open, i + 1), error: '' };
    }
    i++;
  }
  return { body: '', error: 'function ' + name + ' 的函数体花括号没配上' };
}

function skipString(txt, i, quote) {
  var j = i + 1;
  while (j < txt.length) {
    if (txt[j] === '\\') { j += 2; continue; }
    if (txt[j] === quote) return j + 1;
    j++;
  }
  return txt.length;
}
function skipLineComment(txt, i) {
  var nl = txt.indexOf('\n', i);
  return nl < 0 ? txt.length : nl;
}
function skipBlockComment(txt, i) {
  var end = txt.indexOf('*/', i + 2);
  return end < 0 ? txt.length : end + 2;
}

/** 把 `{ normal: '正常运行', … }` 这种字面量拆成 [{key, text}]（值必须是字符串字面量）。 */
function readLiteralPairs(objText) {
  var out = [];
  var re = /(^|[{,])(?:\s*)([A-Za-z_$][\w$]*|'[^']*'|"[^"]*")\s*:\s*(['"])([^'"\\]*)\3/g;
  var m;
  while ((m = re.exec(objText))) {
    out.push({ key: m[2].replace(/^['"]|['"]$/g, ''), text: m[4] });
  }
  return out;
}

/** 找出 `名字 = {` 在那个范围内出现几次、并取第一份的花括号内容。 */
function findObjectLiteral(txt, anchor) {
  var hits = txt.split(anchor).length - 1;
  if (hits !== 1) return { obj: '', error: anchor + ' 命中 ' + hits + ' 次（要求恰好 1 次）' };
  var open = txt.indexOf('{', txt.indexOf(anchor));
  if (open < 0) return { obj: '', error: anchor + ' 后面没有花括号' };
  var depth = 0, i = open;
  while (i < txt.length) {
    var ch = txt[i];
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(txt, i, ch); continue; }
    if (ch === '/' && txt[i + 1] === '/') { i = skipLineComment(txt, i); continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { obj: txt.slice(open, i + 1), error: '' };
    }
    i++;
  }
  return { obj: '', error: anchor + ' 的花括号没配上' };
}

/**
 * 读出「界面上真实会显示的那几个字」。
 * 返回 `{ labels: [{from, text}], readErrors: [字符串] }` ——
 * ⚠️ 读不出来时**必须**留下 readErrors，绝不能返回一个空 labels 就完事：
 * 空清单在下游长得像"全部核过了"。
 */
function readUiLabels(root) {
  var labels = [];
  var readErrors = [];

  function read(rel) {
    try {
      return fs.readFileSync(path.join(root || ROOT, rel), 'utf8');
    } catch (e) {
      readErrors.push(rel + ' 读不到：' + String((e && e.message) || e));
      return '';
    }
  }

  // ① content.js 的 status 徽标取值表（必须锚在 setStatusPanel 里 —— content.js 还有
  //    第二份同形状 labels（jobKindLabel），全局找 `labels = {` 会命中 2 次拿错那份）
  var cTxt = read(CONTENT_JS);
  if (cTxt) {
    var fn = findFunctionBody(cTxt, 'setStatusPanel');
    if (fn.error) {
      readErrors.push(CONTENT_JS + ' 的状态徽标取值表锚点失效：' + fn.error);
    } else {
      var lit = findObjectLiteral(fn.body, 'labels = {');
      if (lit.error) {
        readErrors.push(CONTENT_JS + ' 的状态徽标取值表锚点失效：' + lit.error);
      } else {
        var pairs = readLiteralPairs(lit.obj);
        if (!pairs.length) {
          readErrors.push(CONTENT_JS + ' 的状态徽标取值表里读不出任何「键: ' + "'字样'" +
            '」形式的取值 —— 取值表形状改了，审计口径要跟着改，不许静默当"没东西要核"');
        }
        pairs.forEach(function (p) {
          if (!p.text) {
            readErrors.push(CONTENT_JS + ' 的状态徽标取值「' + p.key + '」是空串 —— 值被读丢了');
            return;
          }
          labels.push({ from: CONTENT_JS + ' setStatusPanel 徽标 ' + p.key, text: p.text });
        });
      }
    }
  }

  // ② popup 顶部那颗状态徽章的两个分支字样
  var pTxt = read(POPUP_JS);
  if (pTxt) {
    var anchor = 'runState.textContent';
    var hits = pTxt.split(anchor).length - 1;
    var line = '';
    if (hits !== 1) {
      readErrors.push(POPUP_JS + ' 的顶部状态字样锚点失效：' + anchor + ' 命中 ' + hits + ' 次（要求恰好 1 次）');
    } else {
      line = pTxt.slice(pTxt.indexOf(anchor), pTxt.indexOf('\n', pTxt.indexOf(anchor)));
      var m = line.match(/=\s*[^?]{0,40}\?\s*(['"])([^'"]+)\1\s*:\s*(['"])([^'"]+)\3/);
      if (!m) {
        readErrors.push(POPUP_JS + ' 顶部状态那一格读不出「开 / 关」两个字样（这一行形状改了）：' +
          line.trim().slice(0, 80));
      } else {
        labels.push({ from: POPUP_JS + ' 顶部状态（开启）', text: m[2] });
        labels.push({ from: POPUP_JS + ' 顶部状态（未开启）', text: m[4] });
      }
    }
  }

  // ③ content.js 的面板第二行「执行任务：××」—— 任务种类词表
  //    （同样必须锚在函数体里：content.js 有两份同形状的 `labels = {`，全局找命中 2 次）
  if (cTxt) {
    var kfn = findFunctionBody(cTxt, 'jobKindLabel');
    if (kfn.error) {
      readErrors.push(CONTENT_JS + ' 的任务种类词表锚点失效：' + kfn.error);
    } else {
      var klit = findObjectLiteral(kfn.body, 'labels = {');
      if (klit.error) {
        readErrors.push(CONTENT_JS + ' 的任务种类词表锚点失效：' + klit.error);
      } else {
        var kpairs = readLiteralPairs(klit.obj);
        if (kpairs.length < 2) {
          readErrors.push(CONTENT_JS + ' 的任务种类词表只读出 ' + kpairs.length +
            ' 个「键: ' + "'字样'" + '」取值 —— 表形状改了，审计口径要跟着改，不许静默缩成"只核一种"');
        }
        kpairs.forEach(function (p) {
          if (!p.text) {
            readErrors.push(CONTENT_JS + ' 的任务种类词「' + p.key + '」是空串 —— 值被读丢了');
            return;
          }
          labels.push({ from: CONTENT_JS + ' jobKindLabel 种类 ' + p.key, text: p.text, kindKey: p.key });
        });
      }
    }
  }

  // ④ 弹窗里每一枚开关的名字（批次 129）—— 界面有、说明书没教的那一族
  var sw = readPopupSwitches(root);
  (sw.errors || []).forEach(function (e) { readErrors.push(e); });
  sw.items.forEach(function (x) {
    labels.push({ from: POPUP_HTML + ' 开关 ' + x.key, text: x.text, switchKey: x.key });
  });

  // ⑤ 白名单里那几枚按钮的名字（#211）—— 「界面有这枚按钮、说明书没教它叫什么」那一族
  var bt = readPopupButtons(root);
  (bt.errors || []).forEach(function (e) { readErrors.push(e); });
  bt.items.forEach(function (x) {
    labels.push({ from: POPUP_HTML + ' 按钮 ' + x.key, text: x.text, buttonKey: x.key });
  });

  // ⑥ 键对账的**期望**从仲裁真源读（读不出来也要留话，不许当成"没键要对"）
  var kres = readJobKinds(root);
  if (kres.error) readErrors.push(kres.error);

  // ⑦ 医生卡片上按钮的字样（批次 375）—— 沙盒实测：说明书教的是「打开 Key 那一格」，
  //    盘上发出去的那枚写着「去设置里补」，这一族没有尺盯着就一直漂着。
  var dg = readDiagActions(root);
  (dg.errors || []).forEach(function (e) { readErrors.push(e); });
  dg.items.forEach(function (x) {
    labels.push({ from: PET_JS + ' 医生按钮 ' + x.key, text: x.text, diagKey: x.key });
  });

  return { labels: labels, readErrors: readErrors, kinds: kres.kinds,
    switches: sw.items, switchIds: sw.ids, buttons: bt.items, diagActions: dg.items };
}

/**
 * 面板第二行**会出现**的英文种类键，从仲裁真源 src/page/60-tasks-detect.js 读：
 *   `fromDom = 'x'`（DOM 那一路逐族给出）与兜底 `|| 'other'`。
 * 读不出来时返回 `{ error: … }`，不许返回空清单 —— 空清单会让「键没配齐」这一格永远绿。
 */
function readJobKinds(root) {
  var txt;
  try {
    txt = fs.readFileSync(path.join(root || ROOT, DETECT_JS), 'utf8');
  } catch (e) {
    return { kinds: [], error: DETECT_JS + ' 读不到：' + String((e && e.message) || e) };
  }
  var kinds = [];
  var m, re = /fromDom = '([a-z][a-z-]*)'/g;
  while ((m = re.exec(txt))) {
    if (kinds.indexOf(m[1]) === -1) kinds.push(m[1]);
  }
  if (/\)\s*\|\|\s*'other'/.test(txt)) kinds.push('other');
  if (kinds.length < 2) {
    return { kinds: [], error: DETECT_JS + ' 里只读出 ' + kinds.length +
      ' 个任务种类键（`fromDom = ' + "'x'" + '` 的形状改了？）—— 对账这一格要跟着改口径，不许静默当"没键要对"' };
  }
  return { kinds: kinds, error: '' };
}

/* ---------------------------------------------------------------- 弹窗开关名 */

/**
 * 标签里那截 HTML → 页面上读到的一行字。
 * ⚠️ 行内标签**剥成空串**而不是空格，与 visibleText 同一口径（`<span>` 在页面上不产生空格）；
 * 两边口径不一致时，这条闸会把"页面根本连得上的一句话"读成两份字。
 */
function inlineTextOf(raw) {
  return String(raw == null ? '' : raw).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

/** 取某个 id 的开关元素**内部**那段 HTML（只处理这两三种控件形状：找不到闭合就交空串）。 */
function innerHtmlOfId(html, id, tagName) {
  var esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  var openRe = new RegExp('<' + tagName + '\\s[^>]*\\bid="' + esc + '"[^>]*>', 'i');
  var m = openRe.exec(html);
  if (!m) return '';
  var closeRe = new RegExp('</' + tagName + '>', 'i');
  var rest = html.slice(m.index + m[0].length);
  var c = closeRe.exec(rest);
  return c ? rest.slice(0, c.index) : '';
}

/**
 * 弹窗里每一枚开关的**界面上的字**，两种形状都要覆盖（批次 129 实测：只认前一种会漏掉
 * 顶部那枚「精简 / 精美」分段开关 —— 它是个 `<button role="switch">`，字在自己那两个
 * `<span>` 里，压根没有 `<label for>`）：
 *   A. `<label for="K">文案</label>` + 页面上有 `id="K"` 且 `role="switch"`；
 *   B. 没有 label 的开关：读它自己内部的 `<span>` 文字，一个字都读不出 = 报红。
 * ⚠️ 只认开关：输入框 / 下拉 / 文本域的 label 不是"会显示的状态字"，混进来就是一片误报。
 * 返回 `{ items: [{key, text}], ids: [所有开关 id], errors: [字符串] }`。
 */
function readPopupSwitches(root) {
  var txt;
  try {
    txt = fs.readFileSync(path.join(root || ROOT, POPUP_HTML), 'utf8');
  } catch (e) {
    return { items: [], ids: [], errors: [POPUP_HTML + ' 读不到：' + String((e && e.message) || e)] };
  }
  var items = [], errors = [], ids = [], paired = {};

  // ---- 先把所有 role="switch" 的 id 数出来（这一份是"一枚都不许漏"的尺）----
  var tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\s[^>]*role="switch"[^>]*>/g, tm;
  while ((tm = tagRe.exec(txt))) {
    var idm = /\bid="([^"]+)"/.exec(tm[0]);
    if (!idm) {
      errors.push(POPUP_HTML + ' 有一枚 role="switch" 没有 id —— 对不上界面字样，' +
        '第 27 项的开关这一族要跟着改口径：' + tm[0].slice(0, 70));
      continue;
    }
    if (ids.indexOf(idm[1]) === -1) ids.push(idm[1]);
  }
  if (ids.length < SWITCH_FLOOR) {
    errors.push(POPUP_HTML + ' 只数到 ' + ids.length + ' 枚 role="switch"（要求至少 ' + SWITCH_FLOOR +
      ' 枚）—— 弹窗改成别的控件形状了，这一族要跟着改口径，不许静默当"没有开关要核"');
  }

  // ---- A. label ↔ 开关 配对 ----
  var re = /<label\s[^>]*for="([^"]+)"[^>]*>([\s\S]*?)<\/label>/gi;
  var m;
  while ((m = re.exec(txt))) {
    var key = m[1];
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key)) {
      errors.push(POPUP_HTML + ' 有一处 label 的 for="' + key + '" 不是合法 id —— 配对那一格要跟着改口径');
      continue;
    }
    if (ids.indexOf(key) === -1) continue;
    var text = inlineTextOf(m[2]);
    if (!text) {
      errors.push(POPUP_HTML + ' 的开关「' + key + '」label 文案是空串 —— 值被读丢了');
      continue;
    }
    paired[key] = 1;
    items.push({ key: key, text: text });
  }

  // ---- B. 没有 label 的开关：读它自己身上的字（分段开关那一族）----
  ids.forEach(function (id) {
    if (paired[id]) return;
    var openRe = new RegExp('<([a-zA-Z][a-zA-Z0-9-]*)\\s[^>]*\\bid="' +
      id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*role="switch"', 'g');
    var om = openRe.exec(txt);
    if (!om) {
      errors.push(POPUP_HTML + ' 的开关「' + id + '」找不到开标签 —— 配对口径失效');
      return;
    }
    var inner = innerHtmlOfId(txt, id, om[1]);
    var spans = [], sm, spRe = /<span[^>]*>([\s\S]*?)<\/span>/gi;
    while ((sm = spRe.exec(inner))) {
      var s = inlineTextOf(sm[1]);
      if (s) spans.push(s);
    }
    if (!spans.length) spans = [inlineTextOf(inner)].filter(Boolean);
    if (!spans.length) {
      errors.push(POPUP_HTML + ' 的开关「' + id + '」既没有 label、身上也读不出任何字 —— ' +
        '这一枚说明书教不到，闸必须响，不许静默跳过');
      return;
    }
    spans.forEach(function (s) { items.push({ key: id, text: s }); });
  });

  if (items.length < SWITCH_FLOOR) {
    errors.push(POPUP_HTML + ' 只读出 ' + items.length + ' 个开关界面上的字（要求至少 ' + SWITCH_FLOOR +
      ' 个）—— 配对口径失效，不许静默缩成"只核这几个"');
  }
  return { items: items, ids: ids, errors: errors };
}

/**
 * 白名单里那几枚按钮**界面上写的那行字**（#211 新接的一族）。
 * 形状：`<button … id="K" …>文案</button>` —— 只认白名单，别扩成"全部按钮"（会误报）。
 * 读不出来（id 不见了 / 身上空串）一律进 `errors`：**不许静默缩成"没有按钮要核"**
 * （AGENTS §2 #12：读不出单独占一格；口径同上面开关那一族）。
 * 返回 `{ items: [{key, text}], errors: [字符串] }`。
 */
function readPopupButtons(root) {
  var txt;
  try {
    txt = fs.readFileSync(path.join(root || ROOT, POPUP_HTML), 'utf8');
  } catch (e) {
    return { items: [], errors: [POPUP_HTML + ' 读不到：' + String((e && e.message) || e)] };
  }
  var items = [], errors = [];
  if (!TAUGHT_BUTTON_IDS.length) {
    return { items: [], errors: [POPUP_HTML + ' 按钮那一族的白名单是空的 —— 这一格等于不存在，' +
      '要么把要教的按钮 id 写进 TAUGHT_BUTTON_IDS，要么把这一族整条删掉并改第 27 项的口径'] };
  }
  TAUGHT_BUTTON_IDS.forEach(function (id) {
    var esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var openRe = new RegExp('<([a-zA-Z][a-zA-Z0-9-]*)\\s[^>]*\\bid="' + esc + '"', 'i');
    var om = openRe.exec(txt);
    if (!om) {
      errors.push(POPUP_HTML + ' 里找不到 id="' + id + '" 那枚按钮 —— 白名单过期了，' +
        '按钮那一格从来没在核任何东西，改名字要同时改这里');
      return;
    }
    var text = inlineTextOf(innerHtmlOfId(txt, id, om[1]));
    if (!text) {
      errors.push(POPUP_HTML + ' 的按钮「' + id + '」身上读不出任何字（空串）—— ' +
        '说明书无从教起，这一格不许当"核过了"');
      return;
    }
    items.push({ key: id, text: text });
  });
  return { items: items, errors: errors };
}

/**
 * 医生卡片上按钮的字样，从 popup/pet.js 那张**声明**里读（批次 375）。
 *
 * ⚠️ 锚必须带上 ` = {`：这个名字在 pet.js 里还有**一处使用** `DIAG_ACTION_LABEL[f.action]`，
 *    表整块改名后先命中的是使用处 —— 光搜名字会解析到一块不相干的花括号，
 *    红的不是「表读不出来」而是「那一块形状合口味」，甚至照样打印「都对得上」。
 *    同一发在 tools/audit-diagnose-needles.js 的 labelsFrom 上被沙盒量出来过（批次 375 A2 刀）。
 * 读不出来一律进 `errors`，不许交一份空清单装作核过了（AGENTS §2 #12）。
 * 返回 `{ keys: [...], items: [{key,text}], errors: [字符串] }`。
 */
function readDiagActions(root) {
  var txt;
  try {
    txt = fs.readFileSync(path.join(root || ROOT, PET_JS), 'utf8');
  } catch (e) {
    return { keys: [], items: [], errors: [PET_JS + ' 读不到：' + String((e && e.message) || e)] };
  }
  var lit = findObjectLiteral(txt, 'DIAG_ACTION_LABEL = {');
  if (lit.error) {
    return { keys: [], items: [], errors: [PET_JS + ' 的医生按钮字样表锚点失效：' + lit.error +
      ' —— 表改名或换形状了，「医生按钮」那一族要跟着改口径，不许静默当"医生没有按钮要教"'] };
  }
  var pairs = readLiteralPairs(lit.obj);
  var errors = [];
  if (pairs.length < DIAG_ACTION_FLOOR) {
    errors.push(PET_JS + ' 的医生按钮字样表只读出 ' + pairs.length + ' 行（要求至少 ' +
      DIAG_ACTION_FLOOR + ' 行）—— 有一族的字样被读丢了，不许缩成"只核读得出的那一枚"');
  }
  var items = [];
  pairs.forEach(function (p) {
    if (!p.text) {
      errors.push(PET_JS + ' 的医生按钮字样「' + p.key + '」是空串 —— 值被读丢了，说明书无从教起');
      return;
    }
    items.push({ key: p.key, text: p.text });
  });
  return { keys: items.map(function (x) { return x.key; }), items: items, errors: errors };
}

/* ---------------------------------------------------------------- 说明书可见正文 */
// 行内标签：删掉不产生边界（`正常<b>运行</b>` 页面上就是"正常运行"）。
// 其余标签（含 div / p / td / li / 块级 svg …）一律当一个边界，避免把两块互不相干的
// 文字拼成一个字样 —— 那种"自己拼出来的命中"会让这条闸只会绿。
var INLINE_TAGS = ['b', 'strong', 'i', 'em', 'u', 's', 'span', 'code', 'tt', 'small', 'big',
  'sub', 'sup', 'mark', 'a', 'font', 'abbr', 'cite', 'q'];

/** HTML → 用户在页面上读到的那段文字（注释、script、style 全部去掉）。 */
function visibleText(html) {
  var s = String(html == null ? '' : html);
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, ' ');
  s = s.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ');
  s = s.replace(/<!\s?[a-zA-Z][^>]*>/g, ' ');        // DOCTYPE / 处理指令
  s = s.replace(/<\/?([a-zA-Z][a-zA-Z0-9-]*)[^>]*>/g, function (_m, name) {
    return INLINE_TAGS.indexOf(String(name).toLowerCase()) !== -1 ? '' : '\n';
  });
  s = s.replace(/&nbsp;/gi, ' ').replace(/&[A-Za-z][A-Za-z0-9]{1,7};/g, ' ');
  s = s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return s.replace(/\s+/g, ' ');
}

/* ---------------------------------------------------------------- 审计 */

/**
 * @param labelInfo readUiLabels() 的返回值（也可传自证夹具）
 * @param manualHtml docs/manual.html 原文
 * @returns 问题清单（空数组 = 说明书教的字样与真实界面一致，且真源确实读出来了）
 */
function audit(labelInfo, manualHtml) {
  var info = labelInfo || { labels: [], readErrors: ['没有输入取值表'] };
  var issues = [];

  (info.readErrors || []).forEach(function (e) {
    issues.push('取值真源读不出来：' + e);
  });
  if (!info.labels || !info.labels.length) {
    if (!(info.readErrors || []).length) {
      issues.push('取值真源读不出来：一份取值都没读到，而这条闸报"没问题"等于它不存在');
    }
    return issues;
  }

  var text = visibleText(manualHtml);
  info.labels.forEach(function (lb) {
    if (!lb || !lb.text) return;   // 空值由 readUiLabels 报，这里不重复
    if (text.indexOf(lb.text) === -1) {
      issues.push('界面真实字样「' + lb.text + '」（真源 ' + lb.from + '）在 ' + MANUAL +
        ' 的可见正文里一次都没出现 —— 说明书教的界面字样和真实界面不一致');
    }
  });

  // 键对账：面板会说出的英文种类必须在 jobKindLabel 有中文取值，否则那一格打的是英文原词
  var kindKeys = {};
  info.labels.forEach(function (lb) {
    if (lb && lb.kindKey) kindKeys[lb.kindKey] = lb.text;
  });
  (info.kinds || []).forEach(function (k) {
    if (kindKeys[k]) return;
    issues.push('任务种类「' + k + '」（真源 ' + DETECT_JS + '）在 ' + CONTENT_JS +
      ' 的 jobKindLabel 里没有中文取值 —— 面板第二行会直接打英文原词「执行任务：' + k +
      '」，说明书也教不到它');
  });
  return issues;
}

/* ---------------------------------------------------------------- 自证 */

function fixtureLabels() {
  return [
    { from: CONTENT_JS + ' setStatusPanel 徽标 normal', text: '正常运行' },
    { from: CONTENT_JS + ' setStatusPanel 徽标 wait', text: '等待中' },
    { from: POPUP_JS + ' 顶部状态（开启）', text: '已开启' },
    { from: POPUP_JS + ' 顶部状态（未开启）', text: '未开启' },
    { from: CONTENT_JS + ' jobKindLabel 种类 video', text: '视频播放', kindKey: 'video' },
    { from: CONTENT_JS + ' jobKindLabel 种类 quiz', text: '测验答题', kindKey: 'quiz' },
    { from: POPUP_HTML + ' 开关 restudy', text: '已完成任务重学', switchKey: 'restudy' },
    { from: POPUP_HTML + ' 开关 autoNext', text: '自动下一节', switchKey: 'autoNext' },
    { from: POPUP_HTML + ' 开关 modeSwitch', text: '精简', switchKey: 'modeSwitch' },
    { from: POPUP_HTML + ' 开关 modeSwitch', text: '精美', switchKey: 'modeSwitch' },
    { from: PET_JS + ' 医生按钮 reload', text: '重载这一页', diagKey: 'reload' },
    { from: PET_JS + ' 医生按钮 open-settings', text: '去设置里补', diagKey: 'open-settings' }
  ];
}

function fixtureKinds() {
  return ['video', 'quiz'];
}

function buildCleanManual() {
  return '<!DOCTYPE html>\n<html>\n<head><title>说明书</title></head>\n<body>\n' +
    '<h1>状态面板</h1>\n<p>徽标只会说这几个词：正常运行 / 等待中。</p>\n' +
    '<p>弹窗顶部那一格是「已开启」或「未开启」。</p>\n' +
    '<p>面板第二行会说：执行任务：视频播放、执行任务：测验答题。</p>\n' +
    '<p>弹窗里的开关：已完成任务重学、自动下一节。</p>\n' +
    '<p>顶部那枚分段开关只会说两个字：精简、精美。</p>\n' +
    '<p>她卡片上的按钮只有两种：重载这一页、去设置里补。</p>\n</body>\n</html>\n';
}

function replaceOnce(txt, from, to) {
  var hits = txt.split(from).length - 1;
  if (hits !== 1) throw new Error('自证锚点命中 ' + hits + ' 次（要求恰好 1）: ' + from);
  return txt.replace(from, to);
}

/**
 * 十九格阴性对照。⚠️ `check.js` 第 27 项另存一份按 pin 索引的期望逐格复算 ——
 * 照抄这里的 want，把 want 改成实际值就能让这条闸永远绿（同第 24 / 25 / 26 项的规矩）。
 * 夹具词表是**自己拼的**，不取真代码读出来的值：真代码加一个徽标词时这些格子不该跟着变。
 */
function selfTestCases() {
  var clean = buildCleanManual();
  var labs = fixtureLabels();
  var ok = { labels: labs, readErrors: [], kinds: fixtureKinds() };
  var root = ROOT;

  return [
    { pin: '干净说明书每个字样都点名', labelInfo: ok, txt: clean, want: 0, needle: '',
      note: '四个真实取值都在正文里 → 0 条（会误报的守卫和没有守卫一样害人）' },
    { pin: '少写一个徽标词', labelInfo: ok,
      txt: replaceOnce(clean, '正常运行 / 等待中', '正常运行'), want: 1, needle: '等待中',
      note: '正文删掉一个取值 → 恰好 1 条并点名那个词' },
    { pin: '字样只活在注释里', labelInfo: ok,
      txt: replaceOnce(clean, '<p>徽标只会说这几个词：正常运行 / 等待中。</p>',
        '<!-- 徽标只会说这几个词：正常运行 / 等待中 --><p>徽标只会说这几个词：等待中。</p>'),
      want: 1, needle: '正常运行',
      note: '只在 HTML 注释里出现 = 用户看不见 → 要报（注释不算正文）' },
    { pin: '字样被块级标签切开', labelInfo: ok,
      txt: replaceOnce(clean, '正常运行 / 等待中', '正常</p>\n<p>运行 / 等待中'),
      want: 1, needle: '正常运行',
      note: '两段 <p> 各装半句，页面上是两行 —— 拼出来的命中不算，要报' },
    { pin: '字样被行内标签加粗', labelInfo: ok,
      txt: replaceOnce(clean, '正常运行 / 等待中', '正常<b>运行</b> / 等待中'), want: 0, needle: '',
      note: '<b> 加粗不产生换行，页面上仍是"正常运行" → 不许误报' },
    { pin: '取值表一条都没读出', labelInfo: { labels: [], readErrors: ['content.js 里没读出状态徽标取值表'] },
      txt: clean, want: 1, needle: '取值真源读不出来',
      note: '锚点失效读出 0 个取值 → 必须响（空清单不能被当成"全部核过"）' },
    { pin: '真源只读出一半', labelInfo: { labels: labs,
      readErrors: [POPUP_JS + ' 顶部状态那一格读不出「开 / 关」两个字样'] },
      txt: clean, want: 1, needle: '取值真源读不出来',
      note: '两个真源只读出一个 → 也要响，不许静默缩成"核了四格"' },
    { pin: 'script 里的字样不算教给用户', labelInfo: ok,
      txt: replaceOnce(clean, '<p>弹窗顶部那一格是「已开启」或「未开启」。</p>',
        '<p>弹窗顶部那一格是「已开启」。</p><script>var t = "或「未开启」";</script>'),
      want: 1, needle: '未开启',
      note: '唯一一次出现被搬进 <script> → 用户看不见，要报' },
    { pin: '少写一个任务种类词', labelInfo: ok,
      txt: replaceOnce(clean, '执行任务：视频播放、执行任务：测验答题', '执行任务：视频播放'),
      want: 1, needle: '测验答题',
      note: '说明书漏教一种任务字样 → 恰好 1 条并点名那个词' },
    { pin: '种类表漏一个键', labelInfo: { labels: labs, readErrors: [],
      kinds: fixtureKinds().concat(['vote']) },
      txt: clean, want: 1, needle: '没有中文取值',
      note: '仲裁真源多出一种键而 jobKindLabel 没配中文 → 面板会打英文原词，要报（vote 漏过三周）' },
    { pin: '开关名漏教一枚', labelInfo: ok,
      txt: replaceOnce(clean, '弹窗里的开关：已完成任务重学、自动下一节。', '弹窗里的开关：自动下一节。'),
      want: 1, needle: '已完成任务重学',
      note: '弹窗里有这枚开关而说明书一个字没教 → 恰好 1 条并点名它（restudy 实测就漂成这样）' },
    { pin: '开关配对只读出几枚', labelInfo: { labels: labs, readErrors:
      [POPUP_HTML + ' 只读出 3 个开关界面上的字（要求至少 ' + SWITCH_FLOOR + ' 个）'],
      kinds: fixtureKinds() },
      txt: clean, want: 1, needle: '取值真源读不出来',
      note: '配对口径失效、只读出少数几个 → 要响，不许静默缩成"核了这几个"' },
    { pin: '分段开关只教了一半', labelInfo: ok,
      txt: replaceOnce(clean, '顶部那枚分段开关只会说两个字：精简、精美。',
        '顶部那枚分段开关只会说两个字：精美。'),
      want: 1, needle: '精简',
      note: '一枚开关身上两个字、没有 label 的那一族只教一个 → 要报（modeSwitch 实测就是这个形状）' },
    { pin: '按钮名漏教一枚',
      labelInfo: { labels: labs.concat([{ from: POPUP_HTML + ' 按钮 someBtn', text: '拿一份型号清单', buttonKey: 'someBtn' }]),
        readErrors: [], kinds: fixtureKinds() },
      txt: clean, want: 1, needle: '拿一份型号清单',
      note: '白名单里那枚按钮说明书一个字没教 → 恰好 1 条并点名它（#211 立的这一族，listModels 就是这么漏的）' },
    { pin: '按钮字样只活在 script 里',
      labelInfo: { labels: labs.concat([{ from: POPUP_HTML + ' 按钮 someBtn', text: '拿一份型号清单', buttonKey: 'someBtn' }]),
        readErrors: [], kinds: fixtureKinds() },
      txt: replaceOnce(clean, '</body>', '<script>var t = "拿一份型号清单";</script>\n</body>'),
      want: 1, needle: '拿一份型号清单',
      note: '唯一一次出现在 <script> 里 = 用户看不见 → 要报（与「script 里的字样不算教给用户」同族，但走的是按钮那一族）' },
    { pin: '白名单里的按钮读不出', labelInfo: { labels: labs, readErrors:
      [POPUP_HTML + ' 里找不到 id="listModels" 那枚按钮 —— 白名单过期了'],
      kinds: fixtureKinds() },
      txt: clean, want: 1, needle: '取值真源读不出来',
      note: '按钮改了名/删了而白名单还留着 → 那一格从来没在核东西，必须响，不许静默当"没有按钮要核"' },
    { pin: '医生按钮名漏教一枚', labelInfo: ok,
      txt: replaceOnce(clean, '只有两种：重载这一页、去设置里补。', '只有两种：重载这一页。'),
      want: 1, needle: '去设置里补',
      note: '卡片上真有这枚按钮而说明书教的是别的名字 → 恰好 1 条并点名它（批次 375 沙盒量的就是这一发：手册写「打开 Key 那一格」，盘上发的是「去设置里补」）' },
    { pin: '医生按钮字样表整块读不出', labelInfo: { labels: labs, readErrors:
      [PET_JS + ' 的医生按钮字样表锚点失效：DIAG_ACTION_LABEL = { 命中 0 次（要求恰好 1 次）'],
      kinds: fixtureKinds() },
      txt: clean, want: 1, needle: '取值真源读不出来',
      note: '整张表改了名 → 这一族从来没在核东西，必须响；只搜名字不搜声明会命中使用处、把红落在错的那一句上（同 audit-diagnose-needles 的 labelsFrom 那一发）' },
    { pin: '真说明书对真代码', labelInfo: readUiLabels(root),
      txt: fs.readFileSync(path.join(root, MANUAL), 'utf8'), want: 0, needle: '',
      note: '真取值 + 真说明书 → 0 条（现场这一格）' }
  ];
}

function selfTest() {
  var cases = selfTestCases();
  var bad = [];
  cases.forEach(function (c) {
    var issues;
    try {
      issues = audit(c.labelInfo, c.txt);
    } catch (e) {
      bad.push(c.pin + '：审计抛了 ' + String((e && e.message) || e));
      return;
    }
    var okCount = issues.length === c.want;
    var okNeedle = !c.needle || issues.some(function (x) { return x.indexOf(c.needle) !== -1; });
    if (!okCount || !okNeedle) {
      bad.push(c.pin + ' 期望 ' + c.want + ' 条并含「' + (c.needle || '无') + '」，实际 ' +
        issues.length + ' 条: ' + JSON.stringify(issues.slice(0, 4)));
    }
    console.log('  [' + (okCount && okNeedle ? 'ok' : 'FAIL') + '] ' + c.pin + ' — ' + c.note);
  });
  return bad;
}

/* ---------------------------------------------------------------- CLI */

function main() {
  var args = process.argv.slice(2);
  if (args.indexOf('--selftest') !== -1) {
    console.log('界面字样自证（' + selfTestCases().length + ' 格）：');
    var bad = selfTest();
    if (bad.length) {
      console.log('SELFTEST-FAIL\n' + bad.join('\n'));
      process.exit(2);
    }
    console.log(selfTestCases().length + ' 格全部通过');
    process.exit(0);
  }
  var info = readUiLabels(ROOT);
  var txt = fs.readFileSync(path.join(ROOT, MANUAL), 'utf8');
  var issues = audit(info, txt);
  if (args.indexOf('--json') !== -1) {
    console.log(JSON.stringify({ issues: issues, labels: info.labels, readErrors: info.readErrors,
      kinds: info.kinds }, null, 2));
  } else if (issues.length) {
    console.log(MANUAL + ' 教的界面字样和真实界面不一致（' + issues.length + ' 处）：');
    issues.forEach(function (i) { console.log('  - ' + i); });
    console.log('  改法：字样缺哪一种就把哪一种写进 ' + MANUAL + ' 的可见正文；' +
      '种类键缺中文取值就补 ' + CONTENT_JS + ' 的 jobKindLabel —— 别改这条审计来迁就现状');
  } else {
    console.log(MANUAL + ' 的界面字样与代码一致（' + info.labels.length + ' 个真实取值全部点名，' +
      '其中任务种类 ' + info.kinds.length + ' 种全部有中文取值）');
  }
  process.exit(issues.length ? 1 : 0);
}

if (require.main === module) main();

module.exports = {
  readUiLabels: readUiLabels, readJobKinds: readJobKinds, readPopupSwitches: readPopupSwitches,
  readPopupButtons: readPopupButtons, readDiagActions: readDiagActions,
  TAUGHT_BUTTON_IDS: TAUGHT_BUTTON_IDS, PET_JS: PET_JS, DIAG_ACTION_FLOOR: DIAG_ACTION_FLOOR,
  visibleText: visibleText, audit: audit,
  selfTestCases: selfTestCases, selfTest: selfTest,
  SWITCH_FLOOR: SWITCH_FLOOR
};
