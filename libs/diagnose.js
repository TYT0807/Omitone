/**
 * 本地自愈「医生」的判断层 —— 读运行日志环→ 规则判断 → 有界的结论与建议。
 *
 * 为什么单独成一个 lib 而不是写在弹窗里：同一份判断要在**三处**用 ——
 * 弹窗的「诊」卡片、上课页她自己开口那一句、以及集成测试（Node 直接 require）。
 * 抄三份必然分叉（本项目对"两份真源"的教训见 popup/pet-game.js 的台词池注释）。
 *
 * 三条硬约束（用户原话：输出必须有界，不然面板装不下、容易崩）：
 *   - 结论条数有上限（MAX_FINDINGS），每条的标题/取证/建议各自限长；
 *   - **只读**：本文件不点任何东西、不改任何配置、不发请求 —— 它只说"是什么、怎么办"，
 *     动手的按钮由界面那一层挂现有的动作（重载这一页 / 打开 Key 那一格，见 popup/popup.js 的 petDiagAction）；
 *   - 任何畸形输入都不许抛：读不出就交 `verdict:'unknown'`，**绝不把"读不出"说成"没问题"**
 *     （AGENTS §2 #12 那一族 —— 压成两态迟早变成"我有一科一直没刷"）。
 *
 * ⚠️ 规则里的 needle **必须是源码里真的写出去那句英文**（AGENTS §2 #22：
 *   按中文语义猜一组词去数，结果是四格全 0 条）。新增规则前先在
 *   `src/page/*.js` / `content.js` / `background.js` 里 grep `emitRuntimeLog(` 把真名抄回来，
 *   `selfCheck()` 里那几格假日志就是照抄的原文，改名字它会当场红。
 *
 * 同时兼容 content script 隔离世界（挂 self.OmitoneDiagnose）与 Node（module.exports）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OmitoneDiagnose = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── 有界输出的几个数 ────────────────────────────────────────────────
  var MAX_FINDINGS = 4;        // 卡片最多四条；再多人类不会读
  var TITLE_MAX = 26;
  var ADVICE_MAX = 72;
  var EVIDENCE_MAX = 96;
  var DIGEST_MAX = 900;        // 交给模型解释时的那份摘要（也是"别把整环日志原样塞进提示词"）
  var DEFAULT_WINDOW_MS = 30 * 60 * 1000;
  var MIN_IDLE_WINDOW_MS = 5 * 60 * 1000;   // 「没看到推进」这条至少要攒满 5 分钟才许说
  // 窗口之外那一截只补「有界的一句」，不放宽窗口（放宽等于把三小时前的旧账当现在的事讲）
  var HISTORY_MAX = 3;                      // 更早还见过：最多点名三族
  var HISTORY_MIN_SEVERITY = 2;             // 提醒级不配占这一行（卡片只有八行）

  // 「哪一枚标签页才是她说的那一页」—— 按钮的落点形状只在这里写一份。
  // ⚠️ `REMEDY_STUDY_RE` 与 `background.js` 的 `STUDY_URL_RE` 是同一件事的两份写法（AGENTS §2 #18）：
  //    判断层要同时跑在 content script 的隔离世界与 Node 里（第 35 项 e 格），拿不到后台那份常量，
  //    所以这里另写一次，由 `tools/audit-diagnose-needles.js` 逐字比 `.source` 钉住不许漂。
  var REMEDY_STUDY_RE = /\/mycourse\/studentstudy\b/i;
  var REMEDY_HOME_RE = /\/mycourse\/stu\b|\/mooc2-ans\/mycourse\b/i;
  // 认**主机名**而不是子串：`evilchaoxing.com` 这种形状不能被算成站点页
  var REMEDY_SITE_RE = /^[a-z][a-z0-9+.-]*:\/\/([^/]*\.)?chaoxing\.com[:/]/i;
  // 浏览器自己的页面（弹窗那一枚就是）：重载它对刷课一个字都不做
  var REMEDY_LOCAL_SCHEME_RE = /^(chrome|chrome-extension|edge|about|file|view-source|devtools|blob):/i;

  // 推进类事件：出现这些就说明她真的在往前走（「这段时间没推进」那条要用它当尺）
  var PROGRESS_NEEDLES = [
    'study begin', 'study matched job', 'study next unit', 'study finished on page',
    'study quiz fallback completed', 'media source repaired', 'course switch picked next',
    'course home enter chapter', 'discussion reply submitted', 'vote submitted'
  ];

  // 放弃／媒体隔离那一族「哪些名字必须被针住」也写在正典里 —— 第 35 项第 10 判据拿这一枚
  // 对着 src/page/*.js 真发出去的那句核，守卫脚本里不另抄第二份名单（两份必然分叉）。
  var GIVEUP_FAMILY = ['media recovery exhausted, element quarantined',
    'ppt-audio media quarantined, stop flipping',
    'task point given up (stuck without progress)',
    'discussion reply keeps failing, give up for now',
    // 尽头闸是放弃名单**直接造成**的那道换课闸：它拦住时用户看到的症状是
    // 「这门一直不换」，针掉了医生就只剩一句「没进展」，所以一并钉进名单（批次 374）。
    'course leave held, not at course end', 'course leave blocked by discussion'];

  // ── 规则表 ──────────────────────────────────────────────────────────
  // severity：3=停下活来了 2=这一路走不通 1=可能只是形状 0=正常收尾的话
  // action：'' = 没有安全的自动动作（只能照建议手动做）；其余两种都是**界面里本来就有的按钮**
  // ⚠️ **往这张表加字段之前**先看一把尺：`npm run check` 第 51 项（真源 `tools/audit-rule-shape.js`）钉着这六枚键
  //   与各自值类 —— 对象值／正则／方法／`null` 一律红。两处消费方快照（e2e 的 `snap()`、集成层 ㊽ 的 `saved`）必须
  //   按**现行键集动态枚**，否则「比对恒等、还原是空操作」，改脏的规则顺着 require 缓存漏给后面每一场（队列 #206）。
  var RULES = [
    {
      code: 'bridge-lost', severity: 3, action: 'reload',
      needles: ['page script no response after tag injection', 'scope lost, bridge stopped',
        'page change restart failed', 'content startup failed'],
      title: '这一页没跟插件接上',
      advice: '先点「重载这一页」，多半就好了；还是不行就去 edge://extensions 自己重新加载一次（这个按钮只管刷新页面）'
    },
    {
      code: 'media-dead', severity: 3, action: 'reload',
      needles: ['media pipeline dead', 'media has no source', 'media error', 'media play failed'],
      title: '视频播不出来',
      advice: '重新加载这一页；仍不行就点一下播放键，补一次用户手势'
    },
    // 放弃／媒体隔离这一族的针**取自代码真发出去的那句**（§2 第 22 条）：
    // 名字由 `tools/audit-diagnose-needles.js` 第 35 项对着 src/page/*.js 的 emitRuntimeLog 逐字核。
    {
      code: 'media-giveup', severity: 3, action: 'reload',
      needles: ['media recovery exhausted, element quarantined', 'ppt-audio media quarantined, stop flipping'],
      title: '这段视频反复放不出来',
      advice: '先点「重载这一页」，这一小段被跳过的记录会跟着没；还是放不出来就把日志发我看看'
    },
    {
      code: 'task-giveup', severity: 2, action: 'reload',
      needles: ['task point given up (stuck without progress)'],
      title: '有一处任务点先跳过去了',
      // ⚠️ 这一型挂的按钮治不了它自己的抱怨：放弃名单落 localStorage（`_taskGiveUpStoreKey`，24 小时），
      //    整页重载以后照旧 —— 与上面 `media-giveup` 那份 `WeakMap` 正好相反。所以这句话必须写明
      //    "重载不清这份名单"，并给出盘上真存在的那一发（手册 §3.6 的控制台入口表里有）。
      //    由第 35 项判据 13（落点维）对着 `src/page/*.js` 钉住，不许改回含糊写法。
      advice: '这一处一天内不再试。重载不清这份名单，明天它会自己再试；一直跳过就把日志发我看看'
    },
    {
      code: 'disc-giveup', severity: 2, action: '',
      needles: ['discussion reply keeps failing, give up for now'],
      title: '讨论的回帖发不出去',
      advice: '你自己在讨论页手动回一次；这一天这边不再自动试这一条，明天它会自己再来'
    },
    // 尽头闸（`_courseEndBlock`）那一族：四格各占一条，**不许并成一句「这门卡着」**——
    // 拦①是目录计数与放弃名单的差值、拦②是站点首页进度、还有一格是根本没读出来（§2 第 12 条）。
    // 名字逐字抄自 src/page/64-tasks-loop.js 的 emitRuntimeLog（号现读：grep -n "course leave " src/page/64-tasks-loop.js）。
    {
      code: 'course-end-held', severity: 2, action: '',
      needles: ['course leave held, not at course end'],
      title: '这门走到头却没换下一门',
      advice: '剩下的多半是你刚跳过的那几处，或者要先闯关的章节；一天后它会自己再试，你也可以手动做一次那一节'
    },
    {
      code: 'course-home-need', severity: 2, action: '',
      needles: ['course leave blocked by course-home unfinished'],
      title: '课程首页说这门还没刷完',
      advice: '回课程首页看未完成的任务点：前章没交的作业或考试也算在这里，补齐才会换下一门'
    },
    {
      code: 'course-home-unreadable', severity: 2, action: '',
      needles: ['course leave blocked by unreadable course home'],
      title: '这门作业进度看不准',
      advice: '刷新课程首页没用：进度是这边在后台自己看的；要点「重载这一页」才会重新问一次。看不准时它不说做完了，也不硬换课'
    },
    {
      code: 'disc-leave-blocked', severity: 2, action: '',
      needles: ['course leave blocked by discussion'],
      title: '讨论没发出去扣着这门',
      advice: '手动回一次帖就放行；一直发不出去就等它 24 小时后自己放弃再换'
    },
    {
      code: 'start-stuck', severity: 2, action: 'reload',
      needles: ['media start stuck, no site start control', 'media start stuck, left to human'],
      title: '视频开头卡住没动',
      advice: '点一下「开始」或按 F5；常卡就关掉 Edge「效率模式」'
    },
    {
      code: 'stuck', severity: 3, action: 'reload',
      needles: ['study stuck:'],
      title: '这一节卡住已停转',
      advice: '插件已自己刷新过一次、随后按住这一节不再重扫（右下角有倒计时）；把压着的那枚任务点做完或手动点一次下一节会立刻继续'
    },
    {
      code: 'captcha-human', severity: 3, action: '',
      needles: ['needs a human', 'stop spending', 'waiting for a human',
        'captcha submit: no strategy worked'],
      title: '验证码要你亲自看一眼',
      advice: '手动过一次验证码就好，这一题这边先不碰它；过完它会自己接着做下去'
    },
    {
      code: 'displaced', severity: 3, action: '',
      needles: ['study displaced, gave up', 'study displaced, held back'],
      title: '账号被其它页面顶掉',
      advice: '同一账号只留一个学习通标签页，关掉多余页再刷这门'
    },
    {
      code: 'displaced-back', severity: 0, action: '',
      needles: ['study displaced, back on study page'],
      title: '被顶掉后又回到了学习页',
      advice: '这一句只是报平安：页面已回到章节，不用你做什么'
    },
    {
      code: 'foreign-ext', severity: 2, action: '',
      needles: ['检测到其他浏览器扩展注入了页面资源'],
      title: '有别的扩展在抢视频',
      advice: '先停掉别的刷课类扩展，免得两边抢同一段视频；停完点「重载这一页」再看看'
    },
    {
      code: 'garbled', severity: 2, action: 'reload',
      needles: ['quiz paused: text stays garbled', 'font decrypt miss', 'font decrypt incomplete'],
      title: '题干出现乱码',
      advice: '刷新这一页重挂字体表；仍乱码就把这段日志贴出来'
    },
    {
      code: 'api-missing', severity: 2, action: 'open-settings',
      needles: ['skip quiz because api unavailable', 'skip popup quiz because api unavailable',
        'api connection failed, skip quiz', 'quiz blocked by api, holding unit'],
      title: '还没填 API 地址或 Key',
      advice: '去设置里填好 API 地址与 Key，再点「检测 API 连接」确认一下；这两样要你自己填，这边不替你找'
    },
    {
      code: 'llm-fail', severity: 2, action: 'open-settings',
      needles: ['llm_request rejected (permanent)', 'quiz llm rejected permanently, no retry',
        'llm_request direct failed', 'vision request failed', 'llm_request aborted'],
      title: '问模型没要到答案',
      advice: '看看那家还剩多少钱、模型名有没有写错；先换成常用的那个模型试一轮'
    },
    {
      code: 'watchdog', severity: 2, action: 'reload',
      needles: ['tick watchdog: stuck tick force-released'],
      title: '这一拍卡住后被放行了',
      advice: '偶尔一次会自己过去；反复出现先点「重载这一页」，还是反复就去 edge://extensions 自己重载（按钮只刷新页面），并附上这段日志'
    },
    {
      code: 'quiz-zero', severity: 1, action: 'reload',
      needles: ['quiz scan found 0 questions', 'quiz skipped: no question could be filled'],
      title: '当前页面没抓到题目',
      advice: '先确认这一节确实有题目，再刷新这一页重新看一次'
    },
    {
      code: 'wrong-entry', severity: 1, action: '',
      needles: ['study idle declined', 'course home declined', 'study idle: not our page'],
      title: '当前不是可刷课页面',
      advice: '从课程目录点进具体章节，别停在门户或个人中心页'
    },
    {
      code: 'switch-budget', severity: 1, action: 'open-settings',
      needles: ['course switch declined: switch budget used up',
        'course switch declined: auto switch is off'],
      title: '自动换课被上限或开关拦住',
      advice: '设置「任务点」那一栏里开「刷完自动换下一门」；上限没有界面入口，也可手动进下一门，或关掉再打开刷课重新起账'
    },
    // 「乱选把整卷填满之后没交卷」那一族（队列 #319 / 批次 508）—— 三格分开，⛔ 压成一条「交卷失败」：
    // 入口根本没有／动作发出去报错／只是被临时闸按住，用户要做的是三件不同的事。
    // 针逐字抄自批次 507 真写出去那几发（号现读 grep -n "auto submit skipped" src/page/75-quiz-dom.js）。
    {
      code: 'quiz-unsubmitted', severity: 2, action: '',
      needles: ['auto submit skipped', 'quiz submit attempted but no button found'],
      title: '卷子填满了却交不出去',
      advice: '这一页没给能按得动的交卷按钮，这边交不出去；你自己点一次交卷，反复这样就发日志来看看'
    },
    {
      code: 'quiz-submit-error', severity: 2, action: '',
      needles: ['quiz submit call threw', 'quiz submit direct path failed'],
      title: '按了交卷，那边报错了',
      advice: '这边已不再原样重交，免得一次次数着报错；你自己点一次交卷，还是不行就发日志来看看'
    },
    {
      code: 'quiz-submit-held', severity: 1, action: '',
      needles: ['quiz submit deferred', 'quiz review window dropped by runtime reset'],
      title: '到点了先按住没交',
      advice: '刚交过一次还在学习通回话，或者几秒内已经试过；中途换页回来那几十秒会重新留一次，先等一会儿'
    },
    // 后台那一侧「交卷看护」那一族（队列 #323 / 批次 512）—— 14 枚针逐字抄自 `background.js` 的
    // `submitWatchdogLog(` 调用点（号现读 `grep -n "submitWatchdogLog(" background.js`）。
    // ⛔ 与上面 508 那三枚混成一格：那三枚说的是**页面里那一发交卷动作**（入口没有／发出去报错／被临时闸按住），
    // 这一族说的是**后台替那一发收尾时看到了什么**，用户要做的事不同（切前台／按 F5／手动点一次提交／什么都不用做）。
    // ⚠️ 落点：这一族由后台写进**持久环**（`runtimeLogs.handle`），只有弹窗那张「本地体检」读得到；
    //   页面她自己开口那一句读的是 content 侧那枚内存环 `doctorRing`，永远看不见后台那一发 ——
    //   气泡的沉默不等于「没这回事」，别拿气泡没说话当这一族不存在的证据（AGENTS §2 #26）。
    {
      code: 'submit-reload', severity: 2, action: '',
      needles: ['quiz submit hung, reload page', 'quiz submit guard deferred too long, reload once'],
      title: '交卷没回音，已自动刷新那一页',
      advice: '后台等不到回话，自己刷新过一次那一页；开着别关，它还会再试一次'
    },
    {
      code: 'submit-handed-back', severity: 2, action: '',
      needles: ['quiz submit hung, give up quiz', 'quiz submit hung, reload to hand off',
        'quiz submit guard ignored, quiz already gave up'],
      title: '这一卷交不上，已交回给你',
      advice: '刷新过还是没回音，插件不再自动重试这一题；请自己点一次提交'
    },
    {
      code: 'submit-no-hook', severity: 2, action: 'reload',
      needles: ['quiz submit guard dropped, page runtime not injected'],
      title: '那一页的插件那一半没接上',
      advice: '先点「重载这一页」；若是刚重载过扩展，还要自己去 edge://extensions 再刷新页面（按钮不做那一发）'
    },
    {
      code: 'submit-stale-guard', severity: 1, action: '',
      needles: ['quiz submit guard dropped, page instance changed'],
      title: '换页之后那笔交卷账作废了',
      advice: '人已离开当时那一卷，后台不再追它；回到这一节重新点提交就会重新登记'
    },
    {
      code: 'submit-tab-asleep', severity: 2, action: '',
      needles: ['quiz submit guard dropped, tab discarded too long',
        'quiz submit guard dropped, tab not ready too long',
        'quiz submit guard deferred, tab not ready'],
      title: '那一页睡着或一直没开完',
      advice: '标签被挂起或长时间没加载完，看护已放手；把那一页切到前台再点提交'
    },
    {
      code: 'submit-alarm-missing', severity: 1, action: '',
      needles: ['quiz submit watchdog alarm create failed',
        'quiz submit watchdog fallback alarm failed',
        'quiz submit watchdog tick unreadable, rearmed'],
      title: '后台那台交卷闹钟没排上',
      advice: '定时那一发创建或读账失败，已尽力补排；偶尔出现不用管，反复出现把日志发出来'
    },
    {
      code: 'unsupported', severity: 1, action: '',
      needles: ['unsupported task point type, skipped'],
      title: '遇到未支持任务点已跳过',
      advice: '这类任务点先手动做一次，把日志里的类型名发出来'
    },
    {
      code: 'keepalive', severity: 0, action: '',
      needles: ['audio keepalive stayed suspended'],
      title: '保活音轨缺用户手势',
      advice: '在页面上随便点一下再开始刷课，不点也不影响正常播放'
    },
    {
      code: 'all-done', severity: 0, action: '',
      needles: ['no course with unfinished task points', 'course finished, back to user center',
        'course finished, auto switch is off'],
      title: '当前课程任务已全部完成',
      advice: '这门课已刷完；想重刷就去设置里开「已完成任务重学」'
    }
  ];

  function clamp(text, max) {
    var s = String(text == null ? '' : text);
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  /** 把一条日志消息取成可比较的形状（去首尾空白、压连续空格）—— 规则匹配用 */
  function norm(entry) {
    if (!entry || typeof entry !== 'object') return null;
    var msg = typeof entry.message === 'string' ? entry.message.replace(/\s+/g, ' ').trim() : '';
    if (!msg) return null;
    var t = Number(entry.time);
    return {
      msg: msg,
      level: ['info', 'warn', 'error', 'debug'].indexOf(entry.level) >= 0 ? entry.level : 'info',
      time: Number.isFinite(t) && t > 0 ? t : 0
    };
  }

  /** 找出一条规则命中了几次、最后一次在什么时候（取证只报这两个数，不抄原话全文） */
  function hitOf(items, needles) {
    var count = 0, lastAt = 0, lastMsg = '';
    for (var i = 0; i < items.length; i += 1) {
      for (var j = 0; j < needles.length; j += 1) {
        if (items[i].msg.indexOf(needles[j]) !== -1) {
          count += 1;
          if (items[i].time >= lastAt) { lastAt = items[i].time; lastMsg = items[i].msg; }
          break;
        }
      }
    }
    return { count: count, lastAt: lastAt, lastMsg: lastMsg };
  }

  function hasProgress(items) {
    for (var i = 0; i < items.length; i += 1) {
      for (var j = 0; j < PROGRESS_NEEDLES.length; j += 1) {
        if (items[i].msg.indexOf(PROGRESS_NEEDLES[j]) !== -1) return true;
      }
    }
    return false;
  }

  /**
   * 「这一枚按钮该落在哪一页」也写在判断层 —— 沙盒实测（批次 375 / t375b-sandbox2 那一轮）：
   * 弹窗那台沉浸窗口里 `query({active:true, currentWindow:true})` 拿到的就是弹窗自己那一枚
   * `chrome-extension://…`，于是「重载这一页」当场被 `chrome-extension:` 那道闸挡回来，
   * 学习页一个字都没动（传给 `tabs.reload` 的 tabId 是空、加载龄只增不减）。
   * 本文件保持纯函数（第 35 项 e 格）：只吃传进来的数组，一个宿主 API 都不碰。
   * @param {Array} tabs 每枚 {id:number, url:string}；url 读不到时是空/缺 —— 那一格不许塌进 'none'
   * @returns {{cell:string, tabId:number, counts:Object, studyCount:number}}
   *   cell 五格各占各的（AGENTS §2 #12）：
   *     'study'        有学习页 —— 就重载它
   *     'course-home'  没有学习页，但有课程首页（换课闸认的就是这一页）
   *     'any-chaoxing' 只找得到别的站点页（门户 / 个人中心）
   *     'none'         一枚站点页都没有
   *     'unreadable'   名单本身读不出（不是数组 / 一枚都读不到地址）
   */
  function pickRemedyTarget(tabs) {
    var counts = { study: 0, home: 0, chaoxing: 0, other: 0, urlless: 0 };
    if (!Array.isArray(tabs)) return { cell: 'unreadable', tabId: 0, counts: counts, studyCount: 0 };
    var first = { study: 0, home: 0, chaoxing: 0 };
    for (var i = 0; i < tabs.length; i += 1) {
      var t = tabs[i];
      var id = t && Number(t.id) > 0 ? Number(t.id) : 0;
      var url = t && typeof t.url === 'string' ? t.url : '';
      if (!url) { if (id) counts.urlless += 1; continue; }
      // 浏览器自己的页面（弹窗那一枚就是）先排掉 —— 重载它对刷课一个字都不做，这正是沙盒量到的那一发
      if (REMEDY_LOCAL_SCHEME_RE.test(url)) { counts.urlless += 1; continue; }
      // 先认**主机**再认路径：`evilchaoxing.com/mycourse/studentstudy` 不是站点页，不许被当成学习页重载
      if (!REMEDY_SITE_RE.test(url)) { counts.other += 1; continue; }
      if (REMEDY_STUDY_RE.test(url)) { counts.study += 1; if (id && !first.study) first.study = id; continue; }
      if (REMEDY_HOME_RE.test(url)) { counts.home += 1; if (id && !first.home) first.home = id; continue; }
      counts.chaoxing += 1; if (id && !first.chaoxing) first.chaoxing = id;
    }
    // 只有「一枚地址都读不出」才许说 unreadable；混合局里读得出的那几枚已经判过了
    if (!counts.study && !counts.home && !counts.chaoxing && !counts.other && counts.urlless) {
      return { cell: 'unreadable', tabId: 0, counts: counts, studyCount: 0 };
    }
    var cell = first.study ? 'study' : (first.home ? 'course-home' : (first.chaoxing ? 'any-chaoxing' : 'none'));
    return {
      cell: cell,
      tabId: cell === 'study' ? first.study
        : (cell === 'course-home' ? first.home : (cell === 'any-chaoxing' ? first.chaoxing : 0)),
      counts: counts,
      studyCount: counts.study
    };
  }

  /** 窗口之外那一截里，够硬（≥ HISTORY_MIN_SEVERITY）却没被窗口内结论点名的族 —— 有界，最多 HISTORY_MAX 条 */
  function historyOf(items, since, skipCodes) {
    var old = items.filter(function (x) { return x.time && x.time < since; });
    if (!old.length) return [];
    var out = [];
    for (var i = 0; i < RULES.length; i += 1) {
      var rule = RULES[i];
      if (rule.severity < HISTORY_MIN_SEVERITY) continue;
      if (skipCodes[rule.code]) continue;      // 窗口内已点过名，不再重复占一行
      var hit = hitOf(old, rule.needles);
      if (!hit.count) continue;
      out.push({
        code: rule.code, severity: rule.severity,
        title: clamp(rule.title, TITLE_MAX), advice: clamp(rule.advice, ADVICE_MAX),
        count: hit.count, lastAt: hit.lastAt
      });
    }
    out.sort(function (a, b) {
      if (b.severity !== a.severity) return b.severity - a.severity;
      return b.lastAt - a.lastAt;
    });
    return out.slice(0, HISTORY_MAX);
  }

  /**
   * 主入口。
   * @param {Array} logs 运行日志环（`omitoneRuntimeLogs` 那一份，条目 {time,level,message,meta}）
   * @param {Object} [opts] { now:毫秒, windowMs:只看这段时间内的日志 }
   * @returns {{verdict:string, findings:Array, stats:Object}}
   *   verdict 四态，各自单独占一格、不许互相压（AGENTS §2 #12 同一族）：
   *     'issue'   有要处理的（severity ≥ 1）
   *     'note'    只是报个平安/提醒（全篇 severity 0，比如"这门刷完了"）
   *     'healthy' 这段时间没发现问题
   *     'unknown' **读不出**（日志环空 / 形状不对）—— 绝不当成"没问题"
   *   stats.maxSeverity：最硬那一格有多硬，页面她自己开口只在 ≥2 时才开（别为一条提醒打断刷课）
   */
  function analyze(logs, opts) {
    var o = opts || {};
    var now = Number(o.now) > 0 ? Number(o.now) : Date.now();
    var windowMs = Number(o.windowMs) > 0 ? Number(o.windowMs) : DEFAULT_WINDOW_MS;
    var stats = {
      total: 0, readable: 0, skipped: 0, errors: 0, warns: 0,
      windowMs: windowMs, spanMs: 0, inWindow: 0, progress: false, maxSeverity: -1
    };
    // ---- 「读不出」单独占一格：不是数组 / 空环 / 全是畸形条目，一律不许说成"没问题" ----
    if (!Array.isArray(logs) || !logs.length) {
      return { verdict: 'unknown', findings: [], stats: stats, note: '日志环是空的或读不出来' };
    }
    stats.total = logs.length;
    var all = [];
    for (var i = 0; i < logs.length; i += 1) {
      var n = norm(logs[i]);
      if (!n) { stats.skipped += 1; continue; }
      stats.readable += 1;
      if (n.level === 'error') stats.errors += 1;
      if (n.level === 'warn') stats.warns += 1;
      all.push(n);
    }
    if (!stats.readable) {
      return { verdict: 'unknown', findings: [], stats: stats, note: '日志条目形状都对不上' };
    }
    var times = all.map(function (x) { return x.time; }).filter(function (x) { return x > 0; });
    if (times.length) stats.spanMs = Math.max.apply(null, times) - Math.min.apply(null, times);
    var since = now - windowMs;
    var items = all.filter(function (x) { return !x.time || x.time >= since; });
    stats.inWindow = items.length;
    stats.progress = hasProgress(items);

    var found = [];
    for (var r = 0; r < RULES.length; r += 1) {
      var rule = RULES[r];
      var hit = hitOf(items, rule.needles);
      if (!hit.count) continue;
      found.push({
        code: rule.code, severity: rule.severity, action: rule.action,
        title: clamp(rule.title, TITLE_MAX), advice: clamp(rule.advice, ADVICE_MAX),
        count: hit.count, lastAt: hit.lastAt,
        evidence: clamp(hit.lastMsg, EVIDENCE_MAX)
      });
    }
    // 「这段时间没看到刷课推进」：只在窗口够长、日志够多、且**没有任何更硬的结论**时才补这一条
    if (!found.length && windowMs >= MIN_IDLE_WINDOW_MS && stats.inWindow >= 3 && !stats.progress) {
      found.push({
        code: 'no-progress', severity: 1, action: '', title: '这段时间没看到刷课推进',
        advice: '先看右下角面板是否已暂停，或确认当前是否为学习页',
        count: stats.inWindow, lastAt: now, evidence: ''
      });
    }
    found.sort(function (a, b) {
      if (b.severity !== a.severity) return b.severity - a.severity;
      return b.lastAt - a.lastAt;
    });
    // 四态里最容易被压掉的是最后两态：**全是"提醒"级（severity 0）时不许说成"有要处理的"**，
    // 否则界面把"刷完了"渲染成一条警报，而她其实只是报个平安。
    stats.maxSeverity = found.length ? found[0].severity : -1;
    var top = found.slice(0, MAX_FINDINGS);
    // ---- 「窗口之外」那一截单独补一句（批次 375 / 沙盒局 A）----
    // 同一份环：30 分钟窗说「没发现要处理的事」，拉到 60 分钟就点名 displaced:3 / media-dead:3。
    // 用户那句「刚才明明被顶了，医生却说没事」不是错觉 —— 但**放宽窗口**会把三小时前的旧账
    // 讲成现在的事，所以窗口不动，只在结论后面补一行有界的「更早还见过」。
    // 只让**卡片真看得见**那几条免重复：被四条上限挤掉的族，窗口外那一发还得说得出。
    var skip = {};
    top.forEach(function (x) { skip[x.code] = 1; });
    var history = historyOf(all, since, skip);
    stats.outWindow = all.length - items.length;
    stats.historyCodes = history.length;
    if (!top.length) return { verdict: 'healthy', findings: [], stats: stats, history: history };
    return {
      verdict: top[0].severity >= 1 ? 'issue' : 'note',
      findings: top, stats: stats, totalRules: found.length, history: history
    };
  }

  function hhmm(ms) {
    if (!(ms > 0)) return '';
    var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /**
   * 给"让她用模型解释一句"用的摘要：**只交结论，不交整环原话**。
   * 硬上限 DIGEST_MAX 字符 —— 超了就整条丢，不许截半句留个断句子。
   */
  function buildDigest(result, maxChars) {
    var cap = Number(maxChars) > 0 ? Number(maxChars) : DIGEST_MAX;
    if (!result || typeof result !== 'object') return '';
    var heads = {
      unknown: '读不出（日志环空或形状不对）',
      healthy: (result.history || []).length ? '这一轮窗口内没发现问题' : '没发现问题',
      note: '只有提醒，没有要处理的（' + ((result.findings || []).length) + ' 条）',
      issue: '有 ' + ((result.findings || []).length) + ' 条要处理'
    };
    var head = '本地体检结论：' + (heads[result.verdict] || '形状不认识');
    var lines = [head];
    var used = head.length;
    (result.findings || []).forEach(function (f) {
      var line = '- ' + f.title + '（' + f.count + ' 次' + (f.lastAt ? '，最后 ' + hhmm(f.lastAt) : '') + '）：' + f.advice;
      if (used + line.length + 1 > cap) return;   // 整条丢，不截半句
      lines.push(line); used += line.length + 1;
    });
    // 窗口之外那一句：说清「不是这一轮」，别让它冒充现在正在发生的事
    var hist = result.history || [];
    if (hist.length) {
      var hline = '（不是这一轮）更早还见过：' + hist.map(function (f) {
        return f.title + ' ' + f.count + ' 次';
      }).join('、');
      if (used + hline.length + 1 <= cap) { lines.push(hline); used += hline.length + 1; }
    }
    return lines.join('\n');
  }

  // ── 自证 ────────────────────────────────────────────────────────────
  // 这一族是"判断"，判断错了比没有判断更害人，所以每条规则都要有一格真日志。
  // ⚠️ fixtures 里的 message **照抄源码里真写出去的那句**（改名字这里当场红）。
  var SELF_CASES = [
    { id: 'empty', logs: [], want: 'unknown', why: '空环不许说成没问题' },
    { id: 'not-array', logs: null, want: 'unknown', why: '读不出单独占一格' },
    { id: 'malformed', logs: [{ x: 1 }, '字符串', null], want: 'unknown', why: '全是畸形条目' },
    { id: 'healthy', logs: [
      { time: 1000, level: 'info', message: 'study begin' },
      { time: 2000, level: 'info', message: 'study matched job' }
    ], want: 'healthy', why: '有推进、无异常' },
    { id: 'bridge', logs: [{ time: 3000, level: 'error', message: 'scope lost, bridge stopped' }],
      want: 'issue', code: 'bridge-lost' },
    { id: 'media', logs: [{ time: 3000, level: 'warn', message: 'media pipeline dead, reload in place' }],
      want: 'issue', code: 'media-dead' },
    { id: 'startstuck', logs: [{ time: 3000, level: 'warn', message: 'media start stuck, left to human' }],
      want: 'issue', code: 'start-stuck' },
    { id: 'stuck', logs: [{ time: 3000, level: 'error', message: 'study stuck: 下一节点了没反应，已停止空转' }],
      want: 'issue', code: 'stuck' },
    { id: 'captcha', logs: [{ time: 3000, level: 'error', message: 'standalone captcha stopped, needs a human' }],
      want: 'issue', code: 'captcha-human' },
    { id: 'displaced', logs: [{ time: 3000, level: 'warn', message: 'study displaced, gave up' }],
      want: 'issue', code: 'displaced' },
    { id: 'foreign', logs: [{ time: 3000, level: 'warn', message: '检测到其他浏览器扩展注入了页面资源，可能与视频卡住有关' }],
      want: 'issue', code: 'foreign-ext' },
    { id: 'garbled', logs: [{ time: 3000, level: 'error', message: 'quiz paused: text stays garbled' }],
      want: 'issue', code: 'garbled' },
    { id: 'api', logs: [{ time: 3000, level: 'warn', message: 'skip quiz because api unavailable' }],
      want: 'issue', code: 'api-missing' },
    { id: 'llm', logs: [{ time: 3000, level: 'error', message: 'llm_request rejected (permanent)' }],
      want: 'issue', code: 'llm-fail' },
    { id: 'watchdog', logs: [{ time: 3000, level: 'error', message: 'tick watchdog: stuck tick force-released, loop resumed' }],
      want: 'issue', code: 'watchdog' },
    { id: 'quizzero', logs: [{ time: 3000, level: 'error', message: 'quiz scan found 0 questions' }],
      want: 'issue', code: 'quiz-zero' },
    { id: 'wrongentry', logs: [{ time: 3000, level: 'warn', message: 'study idle declined: 这一页认不出课程结构，不点前进' }],
      want: 'issue', code: 'wrong-entry' },
    { id: 'budget', logs: [{ time: 3000, level: 'warn', message: 'course switch declined: switch budget used up' }],
      want: 'issue', code: 'switch-budget' },
    { id: 'unsupported', logs: [{ time: 3000, level: 'warn', message: 'unsupported task point type, skipped' }],
      want: 'issue', code: 'unsupported' },
    // 批次 508／队列 #319「她说不出口」那一族：三格各自要点名，且**故意不自动交卷**那一格不许混进来
    { id: 'quizunsub', logs: [{ time: 3000, level: 'warn', message: 'auto submit skipped {"reason":"no-submit-hooks","key":"9527"}' }],
      want: 'issue', code: 'quiz-unsubmitted', why: '填完交不出去要说得出是入口那一格（不是「没尝试」）' },
    { id: 'quizsuberr', logs: [{ time: 3000, level: 'error', message: 'quiz submit direct path failed {"msg":"cannot read property click"}' }],
      want: 'issue', code: 'quiz-submit-error', why: '动作报错与入口没有是两型，落点不同' },
    { id: 'quizsubheld', logs: [{ time: 3000, level: 'info', message: 'quiz submit deferred {"gate":"pending","sinceLastMs":812}' }],
      want: 'issue', code: 'quiz-submit-held', why: '提醒级：进得来卡片，但够不到主动开口那道门槛' },
    { id: 'quizmanual', logs: [{ time: 3000, level: 'info', message: 'quiz held for manual review {"key":"9527"}' }],
      want: 'healthy', why: '用户自己设成不自动交卷 —— 不是交不出去，⛔ 混进 quiz-unsubmitted' },
    // 后台交卷看护那一族各占一格（批次 512 / 队列 #323）：14 枚名字此前**一条都不在表里**，
    // 弹窗那张卡片只能回一句「这次没查出问题」。消息一律逐字抄 `background.js` 真发出去的那句。
    { id: 'subreload', logs: [{ time: 3000, level: 'warn', message: 'quiz submit hung, reload page {"tab":42,"attempt":1}' }],
      want: 'issue', code: 'submit-reload', why: '后台自己刷新过那一页，卡片要说得出是谁刷的' },
    { id: 'subhandback', logs: [{ time: 3000, level: 'warn', message: 'quiz submit hung, give up quiz {"tab":42,"reloads":2}' }],
      want: 'issue', code: 'submit-handed-back', why: '已停手交回给用户 —— 与「自动刷新过」那一格做的是两件不同的事' },
    { id: 'subnohook', logs: [{ time: 3000, level: 'warn', message: 'quiz submit guard dropped, page runtime not injected {"why":"no-content"}' }],
      want: 'issue', code: 'submit-no-hook', why: '那一页的插件没接上，出路是 F5 而不是等' },
    { id: 'substaleguard', logs: [{ time: 3000, level: 'info', message: 'quiz submit guard dropped, page instance changed {"guardDoc":"a","liveDoc":"b"}' }],
      want: 'issue', code: 'submit-stale-guard', why: '换页作废只是形状，不该与「交不出去」同级别' },
    { id: 'subasleep', logs: [{ time: 3000, level: 'warn', message: 'quiz submit guard dropped, tab discarded too long {"hint":"标签休眠不是卷子卡死的证据"}' }],
      want: 'issue', code: 'submit-tab-asleep', why: '标签被浏览器挂起那一族要单独说，⛔ 并入放弃账' },
    { id: 'subalarm', logs: [{ time: 3000, level: 'warn', message: 'quiz submit watchdog alarm create failed {"error":"alarms unavailable"}' }],
      want: 'issue', code: 'submit-alarm-missing', why: '闹钟没排上是后台自己的形状问题，1 级不配占主动开口' },
    { id: 'displacedback', logs: [{ time: 3000, level: 'warn', message: 'study displaced, back on study page {"rescues":3,"courseMatch":"same"}' }],
      want: 'note', code: 'displaced-back', why: '回来那一发是报平安，不许点亮「账号被其它页面顶掉」那条警报' },
    { id: 'keepalive', logs: [{ time: 3000, level: 'warn', message: 'audio keepalive stayed suspended: browser has no user gesture for it' }],
      want: 'note', code: 'keepalive', why: '提醒级不许渲染成警报' },
    { id: 'alldone', logs: [{ time: 3000, level: 'warn', message: 'course finished, auto switch is off' }],
      want: 'note', code: 'all-done', why: '刷完那一句是报平安，不是有活' },
    { id: 'noprog', logs: [
      { time: 1000, level: 'info', message: 'performance profile' },
      { time: 2000, level: 'info', message: 'performance profile' },
      { time: 3000, level: 'info', message: 'performance profile' }
    ], want: 'issue', code: 'no-progress' },
    { id: 'stale-window', stale: true, logs: [
      { time: 1, level: 'error', message: 'study stuck: 下一节点了没反应，已停止空转' }
    ], want: 'healthy', why: '一小时前的旧账不许当现在的结论' },
    // 放弃／媒体隔离那一族各占一格（文件开头写的「每条规则至少一格自证」）；
    // 消息一律**逐字抄代码真发出去的那句**（§2 第 22 条），改名字这格当场红。
    { id: 'mediagiveup', logs: [{ time: 3000, level: 'warn', message: 'media recovery exhausted, element quarantined' }],
      want: 'issue', code: 'media-giveup', why: '元素被隔离以前医生完全不认' },
    { id: 'pptgiveup', logs: [{ time: 3000, level: 'warn', message: 'ppt-audio media quarantined, stop flipping' }],
      want: 'issue', code: 'media-giveup' },
    // 这一格是用户那句「医生好像没有任何用」的正脸：视频卡住时她以前只会说「没进展」（1 级，
    // DOCTOR_MIN_SEVERITY=2 让她闭嘴）。放弃名单一出现，要点名的是 2 级的这一条。
    { id: 'taskgiveup', logs: [
      { time: 1000, level: 'info', message: 'performance profile' },
      { time: 2000, level: 'info', message: 'performance profile' },
      { time: 3000, level: 'warn', message: 'task point given up (stuck without progress)' }
    ], want: 'issue', code: 'task-giveup', why: '有放弃名单时不许只报「没进展」那一级' },
    { id: 'discgiveup', logs: [{ time: 3000, level: 'warn', message: 'discussion reply keeps failing, give up for now' }],
      want: 'issue', code: 'disc-giveup' },
    // 尽头闸四格各占一格（批次 374 / 队列 #180）：消息带上负载形状，验的是「前缀命中」不是整句相等。
    { id: 'endheld', logs: [{ time: 3000, level: 'warn', message: 'course leave held, not at course end {"why":"locked-open"}' }],
      want: 'issue', code: 'course-end-held' },
    { id: 'homeneed', logs: [{ time: 3000, level: 'warn', message: 'course leave blocked by course-home unfinished {"jobs":"3"}' }],
      want: 'issue', code: 'course-home-need' },
    { id: 'homeunread', logs: [{ time: 3000, level: 'warn', message: 'course leave blocked by unreadable course home {"why":"no-row"}' }],
      want: 'issue', code: 'course-home-unreadable' },
    { id: 'discblock', logs: [{ time: 3000, level: 'warn', message: 'course leave blocked by discussion {"blocked":1}' }],
      want: 'issue', code: 'disc-leave-blocked' },
    // 还有得做那一发不许报警（批次 374）：这一门自己没刷完、不换课是对的，名字必须与拦住那一发分开
    { id: 'endwork', logs: [{ time: 3000, level: 'info', message: 'course leave held, work still open {"why":"has-work"}' }], want: 'healthy' },
    { id: 'bounded', logs: (function () {
      var arr = [];
      RULES.forEach(function (r, i) {
        arr.push({ time: 1000 + i, level: 'error', message: r.needles[0] });
      });
      return arr;
    })(), want: 'issue', maxed: true, why: '全中也只能交 4 条' },
    // ---- 窗口之外那一行（批次 375 / 沙盒局 A：30 分钟窗说「没发现要处理的事」，60 分钟窗点名 displaced:3）----
    // `agoMin` 让同一格 fixture 里能同时摆「这一轮的」和「更早的」——`stale` 那一手是整组两小时前，做不到混窗。
    { id: 'history-out', logs: [
      { agoMin: 95, level: 'warn', message: 'study displaced, gave up' }
    ], want: 'healthy', hasHistory: 'displaced', why: '旧账不进结论，但要说得出「更早还见过」' },
    { id: 'history-dedup', logs: [
      { agoMin: 2, level: 'warn', message: 'study displaced, held back' },
      { agoMin: 95, level: 'warn', message: 'study displaced, gave up' }
    ], want: 'issue', code: 'displaced', noHistory: 'displaced', why: '窗口内已点名的族不许在历史行里再说一遍' },
    { id: 'history-soft', logs: [
      { agoMin: 95, level: 'info', message: 'audio keepalive stayed suspended' }
    ], want: 'healthy', noHistoryAny: true, why: '提醒级（severity 0）不配占历史那一行' },
    { id: 'history-maxed', logs: (function () {
      var arr = [{ agoMin: 3, level: 'info', message: 'study matched job' }];
      ['media error', 'study displaced, gave up', 'task point given up (stuck without progress)',
        'api connection failed, skip quiz', 'quiz paused: text stays garbled'].forEach(function (m) {
        arr.push({ agoMin: 95, level: 'error', message: m });
      });
      return arr;
    })(), want: 'healthy', historyMaxed: true, why: '历史行同样有界（≤ HISTORY_MAX 条）' }
  ];

  // 按钮落点那一族：吃的是**标签页名单**，不是日志 —— 单独一组，别硬塞进上面 {logs,want} 那个形状。
  // 每一格都是沙盒里真出现过的形状（t375b-sandbox2 局 B：弹窗那枚 chrome-extension 排在学习页前面）。
  var TARGET_CASES = [
    { id: 't-popup-first', tabs: [
      { id: 43, url: 'chrome-extension://abcdef/popup/popup.html?play=1&open=diag' },
      { id: 40, url: 'http://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=9&courseId=1' }
    ], want: 'study', wantTab: 40, why: '弹窗自己那枚排前面也不许选中它' },
    { id: 't-two-study', tabs: [
      { id: 11, url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=1' },
      { id: 12, url: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=2' }
    ], want: 'study', wantTab: 11, studyCount: 2, why: '两枚学习页要数得出来（被顶下线那一族的真成因）' },
    { id: 't-home', tabs: [
      { id: 21, url: 'chrome-extension://abcdef/popup/popup.html' },
      { id: 20, url: 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=7' }
    ], want: 'course-home', wantTab: 20, why: '没有学习页时退到课程首页（换课闸认这一页）' },
    { id: 't-any', tabs: [
      { id: 30, url: 'https://i.mooc.chaoxing.com/space/index?ws=1' }
    ], want: 'any-chaoxing', wantTab: 30, why: '只剩门户那一枚 —— 说得出来，不含糊成"没找到"' },
    { id: 't-evil-host', tabs: [
      { id: 31, url: 'https://evilchaoxing.com/mycourse/studentstudy' },
      { id: 32, url: 'https://example.com/docs' }
    ], want: 'none', why: '仿冒主机不算站点页（先认主机再认路径）' },
    { id: 't-empty', tabs: [], want: 'none', why: '名单确实是空的 —— 不许塌进"读不出"' },
    { id: 't-urlless', tabs: [{ id: 5 }, { id: 6 }], want: 'unreadable', why: '一枚地址都读不出时单独占一格' },
    { id: 't-not-array', tabs: null, want: 'unreadable', why: '名单本身读不出 —— 与"没有"分开' }
  ];

  /** 把 fixtures 里的小偏移时间换算成"刚刚"（或"两小时前"）——
   *  不换算的话所有条目都落在窗口外，`analyze` 会诚实地说"没发现问题"，
   *  而自证要的正是"这一格真被看到了"（AGENTS §5「红 0 条的第一嫌疑人是根本没跑到」）。
   *  `agoMin` 是**绝对**的"多少分钟以前"，用来在同一格里混摆窗口内与窗口外两截。 */
  function materialize(c, now) {
    if (!Array.isArray(c.logs)) return c.logs;
    var base = (c.stale ? now - 2 * 3600 * 1000 : now - 5 * 60 * 1000);
    return c.logs.map(function (e) {
      if (!e || typeof e !== 'object') return e;
      var clone = {};
      Object.keys(e).forEach(function (k) { clone[k] = e[k]; });
      var ago = Number(e.agoMin);
      if (Number.isFinite(ago) && ago >= 0) { clone.time = now - ago * 60000; return clone; }
      var off = Number(e.time);
      clone.time = base + (Number.isFinite(off) ? Math.min(Math.abs(off), 60 * 1000) : 0);
      return clone;
    });
  }

  /** @returns {{ok:boolean, total:number, problems:Array}} */
  function selfCheck() {
    var problems = [];
    var now = 1700000000000;
    SELF_CASES.forEach(function (c) {
      var res = analyze(materialize(c, now), { now: now, windowMs: 60 * 60 * 1000 });
      if (res.verdict !== c.want) {
        problems.push(c.id + ': 期望 ' + c.want + '，实得 ' + res.verdict);
        return;
      }
      if (c.code && (!res.findings.length || res.findings[0].code !== c.code)) {
        problems.push(c.id + ': 期望点名 ' + c.code + '，实得 ' + (res.findings[0] || {}).code);
      }
      if (c.maxed && res.findings.length !== MAX_FINDINGS) {
        problems.push(c.id + ': 有界上限没生效，交出 ' + res.findings.length + ' 条');
      }
      res.findings.forEach(function (f) {
        if (f.title.length > TITLE_MAX || f.advice.length > ADVICE_MAX || f.evidence.length > EVIDENCE_MAX) {
          problems.push(c.id + '/' + f.code + ': 输出超长（' + f.title.length + '/' + f.advice.length + '/' + f.evidence.length + '）');
        }
      });
      // 窗口之外那一行的四格（批次 375）：说得出 / 不重复 / 提醒级不占行 / 同样有界
      var codes = (res.history || []).map(function (x) { return x.code; });
      if (c.hasHistory && codes.indexOf(c.hasHistory) === -1) {
        problems.push(c.id + ': 旧账在窗口外，历史那一行该点名 ' + c.hasHistory + '，实得 [' + codes.join(',') + ']');
      }
      if (c.noHistory && codes.indexOf(c.noHistory) !== -1) {
        problems.push(c.id + ': ' + c.noHistory + ' 已在窗口内点名，历史行里不许再说一遍');
      }
      if (c.noHistoryAny && codes.length) {
        problems.push(c.id + ': 提醒级旧账不该占历史行，实得 [' + codes.join(',') + ']');
      }
      if (c.historyMaxed && (res.history || []).length !== HISTORY_MAX) {
        problems.push(c.id + ': 历史行的上限没生效，交出 ' + (res.history || []).length + ' 条（上限 ' + HISTORY_MAX + '）');
      }
    });
    // 按钮落点那一族：五格各占各的，选错一枚就是「按钮点了个空」（沙盒局 B 实测那一发）
    TARGET_CASES.forEach(function (c) {
      var got = pickRemedyTarget(c.tabs);
      if (got.cell !== c.want) {
        problems.push(c.id + ': 落点期望 ' + c.want + '，实得 ' + got.cell);
        return;
      }
      if (c.wantTab !== undefined && got.tabId !== c.wantTab) {
        problems.push(c.id + ': 期望交出的 tabId 是 ' + c.wantTab + '，实得 ' + got.tabId);
      }
      if (c.studyCount !== undefined && got.studyCount !== c.studyCount) {
        problems.push(c.id + ': 学习页枚数期望 ' + c.studyCount + '，实得 ' + got.studyCount);
      }
    });
    var d = buildDigest({ verdict: 'issue', findings: [{ title: '甲', count: 2, lastAt: now, advice: '乙' }] });
    if (d.indexOf('甲') === -1 || d.length > DIGEST_MAX) problems.push('digest: 摘要形状不对');
    if (buildDigest(null) !== '') problems.push('digest: 空输入要交空串');
    return { ok: !problems.length, total: SELF_CASES.length + TARGET_CASES.length + 2, problems: problems };
  }

  return {
    analyze: analyze,
    buildDigest: buildDigest,
    selfCheck: selfCheck,
    pickRemedyTarget: pickRemedyTarget,
    RULES: RULES,
    PROGRESS_NEEDLES: PROGRESS_NEEDLES,
    GIVEUP_FAMILY: GIVEUP_FAMILY,
    LIMITS: { MAX_FINDINGS: MAX_FINDINGS, TITLE_MAX: TITLE_MAX, ADVICE_MAX: ADVICE_MAX, EVIDENCE_MAX: EVIDENCE_MAX,
      DIGEST_MAX: DIGEST_MAX, HISTORY_MAX: HISTORY_MAX, HISTORY_MIN_SEVERITY: HISTORY_MIN_SEVERITY }
  };
});
