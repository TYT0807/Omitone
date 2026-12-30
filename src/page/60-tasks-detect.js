/* ==========================================================================
 * Omitone page.js 片段 06/15 —— 任务点：识别与搜索
 * 来源：原 page.js 中散布的 25 处属性（按域重组，原行号已不适用）
 *
 * ⚠️ 本文件不是独立的 JS —— 它是 page.js 的一段切片，单独看必然语法错误。
 *    根目录的 page.js 由 tools/concat-page.js 按文件名排序拼接而成（npm run concat）。
 *    改这个域请改本文件，然后跑 npm run concat；直接改根目录 page.js 会被覆盖。
 *
 * 从页面里找出「这一章还有哪些任务点没做」：附件列表、iframe 探测、任务点分类
 * 把识别结果拼成可执行的 job（附件型 / 合成型 / frame 兜底）
 * OCS 风格的任务点搜索与「已完成」状态识别
 * ⚠️ _getAttachmentWorkType 的判断顺序不能动：isPassed → job:true → job:false → 模块名推断
 * ⚠️ `_ensureOcsStudyRunner` 里的几个 `while (version === _runtimeVersion)` 是**开放条件**循环
 *    （等页面版本号变化才退出），里面还可能有 `await job.func()`。它们都调了
 *    `this._tickProgress(...)` 刷心跳 —— **别删**，否则正常推进的一轮会被看门狗当成卡死。
 *
 * 本段的方法（54 个）：
 *   _detectPageChange、_isCurrentCompleted、_skipIfCompleted、_hasTaskPoint、
 *   _catalogItemForChapter、_catalogUnfinishedCount、_convergeTaskState、
 *   _catalogLeafStates、_catalogCourseScan、
 *   _classifyTaskFrame、_collectVisibleTaskFrames、_getChaoxingAttachments、
 *   _getChaoxingFrameData、_findJobIdInAncestorFrames、_detectChaoxingJobElements、
 *   _matchChaoxingAttachment、_kindFromAttachment、_kindFromChaoxingElements、
 *   _getChaoxingJobName、_getAttachmentWorkType、_buildAttachmentOnlyJob、
 *   _resolveJobFrame、_isJobAlreadySearched、_getAttachmentFingerprint、
 *   _buildSyntheticChaoxingJob、_buildFrameFallbackJob、_isDiscussionModuleFrame、
 *   _isVoteCoverFrame、
 *   _frameRejectSignature、
 *   _maybeHoldSkipForUnparsedQuiz、_maybeHoldSkipForCatalog、_noteCatalogVetoSpent、
 *   _noteQuizParseRetryExhausted、_quizScanRetrySignal、
 *   _noteTaskFrameStillLoading、_skipCompletedEvidence、_searchIFramesOcs、
 *   _taskDiscoveryWindowMs、_noteOcsDiscoveryTick、
 *   _searchChaoxingJobOcs、_jobRejectLogDue、_rejectsAllStillLoading、_studyProgressKey、_nextUnitNoopMemo、_clearNextUnitNoop、
 *   _nextNoopHoldPlan、_nextNoopHoldVerdict、_armNextUnitHold、_holdNextNoopRunner、
 *   _ensureOcsStudyRunner、_searchChaoxingJob、
 *   _getVisibleTaskCompletionState、_isActiveDocumentPending、
 *   _isActiveStudyJobPending
 * ========================================================================== */
// @omitone-part-header-end

    _detectPageChange: function () {
      var frame = this._getMainFrame();
      var raw = frame ? (frame.src || '') : location.href;
      var match = raw.match(/(?:knowledgeid|chapterId)=([^&]+)/i);
      var key = match ? match[1] : raw;
      // 「这一节的目录项被认出来多久了」—— 批次 20-I。
      // 原先 `_chapterChangedAt` 只由 `_resetRuntimeState()` 写，也就是**只有换过章节**才有值，
      // 首次进页面时它是 0。而"帧还没渲染"这个窗口第一次加载时同样存在，
      // 所以这里把**首次认出章节号**也算一次变更（判据见 `_isCurrentCompleted` 末段）。
      var isNewKey = !this._lastChapterKey || this._lastChapterKey !== key;
      if (this._lastChapterKey && this._lastChapterKey !== key) {
        this._resetRuntimeState();
        this._lastLearningCardKey = '';
        this._initCellData();
        console.log('%c[Omitone] chapter changed', 'color:#2196F3');
        emitRuntimeLog('info', 'chapter changed');
      }
      this._lastChapterKey = key;
      if (isNewKey) this._chapterChangedAt = Date.now();
      this._detectLearningCardChange();
    },

    _isCurrentCompleted: function () {
      this._completionEvidence = '';
      if (this._isActiveMediaPending('completion-check')) return false;
      // ⚠️ 批次 10-C：上一轮扫描里若有一帧「有作答框、命中题形容器、却一题没抠出来」，
      //   **这一刻不许宣称整节完成** —— 那一族形状就是真实日志里 00:46:04 的第二份卷子，
      //   重载之后它当场答成 3 题。窗口是有界的（每张卡片一个，见 `_maybeHoldSkipForUnparsedQuiz`），
      //   过期后照旧推进，所以这里买的不是"永久停摆"，是"别把还没长出来的卷子读成已经做完"。
      if (this._quizParseRetryUntil > Date.now()) return false;

      var mainDoc = this._getMainDocument();
      // ⚠️ 判据顺序：**先问「页面上还有没有没做完的可见任务点」，再认「任务点已完成」那句文案**。
      // 原先文案那条排在最前面，而它是**页面级**的：一张卡片里挂两份测验时，
      // 刚交完的那一份就会把这句话渲染出来，另一份还挂在页面上一个字没答。
      // 于是第一份交完 1 秒就 `skip completed` + 点「下一节」，第二份被整节翻过去
      //（2026-11-10 真实日志：19:12:17 `quiz submit finished` → 19:12:18 `skip completed`，
      //  此后整段再没有任何答题记录 = 用户报的「第一次遇到题目过了，第二次不答题」）。
      // 反过来「跳过」是不可逆的、而「多等一轮」只是慢一点，所以这里必须让
      // **未完成任务点的证据压过一句文案**。
      var state = this._getVisibleTaskCompletionState();
      if (state.hasTasks && !state.allFinished) return false;

      try {
        if (mainDoc && /任务点已完成/.test(textOf(mainDoc.body))) {
          this._completionEvidence = 'text-marker';
          return true;
        }
      } catch (e0) {}

      if (state.hasTasks) {
        // ⚠️ 批次 38：走到这里靠的是一份 **absence 证据**（"这一页此刻没认出没做完的框"），
        //   而目录那一项上写着「N个待完成任务点」是一份**正面证据**。让正面证据先按住它一会儿
        //   —— 有界、一张卡片一次，用完照旧放行（判据与实测账见 `_maybeHoldSkipForCatalog`）。
        if (this._maybeHoldSkipForCatalog()) return false;
        this._completionEvidence = 'all-tasks-finished';
        return true;
      }

      // ⚠️ 批次 20-I：下面这四行原判据，是拿用户**正在刷的那门课**（163 个目录项）量出来的，
      //   量到的三条和注释里想的意思相反：
      //   ① 现场只有两种标记，各带一句人话：
      //        `<span class="icon_Completed prevTips">…已完成…</span>`（83 项）
      //        `<span class="catalog_points_yi prevTips">…N个待完成任务点…</span>`（57 项）
      //      `.catalog_points_er` / `.catalog_points_san` 在这门课**一个都没出现**。
      //      原第 94 行把 `catalog_points_yi` 和 `icon_Completed` **并列**当成"这一节已完成"的证据 ——
      //      可 yi 那句文案就是「还有 N 个待完成任务点」，语义正好反。
      //      今天没酿成事故纯属侥幸：`_hasTaskPoint()` 里「目录带 yi 就算有任务点」把它的返回值
      //      兜成 true，末行 `!this._hasTaskPoint()` 于是过不去。**同一个 class 在同一个文件里
      //      被两处读出相反含义**，改哪一处都会把另一处拆掉 —— 现在两处统一口径：
      //      `catalog_points_*` 一律算"还没做完"（那边也一起改了）。
      //   ② 目录项的 id 是 `cur<chapterId>`（140/163 是这个形状），稳态下它与 `.posCatalog_active`
      //      **是同一个元素**；但 active 那一下是平台自己的脚本挪的，而 `_detectPageChange` 读主帧
      //      `src`，**当场就变**。真日志：`chapter changed` 与 `skip completed {by:"catalog-marker",
      //      tasks:0}` 同一秒 —— 认 active 等于允许拿**上一节**的"已完成"给刚切过来的这一节发证。
      //   ③ 平台还留了一份机器可读的正面否决：`<input type="hidden" class="jobUnfinishCount" value="N">`
      //      （现场 57 项带它，值 1~6，与 yi 标记的 N 一致）。N>0 说的是"这一节还有事"，
      //      比"这一瞬间页面里没认出任务点"这种 absence 证据硬。
      // 两道窗口也不许越过：帧自己说还在加载（批次 19-B）时不认目录；章节号刚认出来的
      // 发现窗口内不认目录 —— 目录图标是页面级的，它"显示已完成"时那一节可能还一个字没渲染。
      // 成本是有界的：`_taskDiscoveryWindowMs(0)` = 10 秒，过完照旧推进；
      // 真没任务点的空节由 `_tryAdvanceIdleSection` 那条（自带 30 秒窗和 `study stuck` 日志）接手。
      if (this._taskFrameLoadingUntil > Date.now()) return false;
      if (!this._chapterChangedAt ||
          Date.now() - this._chapterChangedAt < this._taskDiscoveryWindowMs(0)) return false;

      var catalogItem = this._catalogItemForChapter();
      if (!catalogItem) return false;
      if (this._catalogUnfinishedCount(catalogItem) > 0) return false;
      if (catalogItem.querySelector('[class*="catalog_points"]')) return false;
      if (!catalogItem.querySelector('.icon_Completed, .icon_completed')) return false;

      if (this._detectQuiz()) return false;

      var currentVideo = this._getVideoEl();
      if (currentVideo && !currentVideo.ended) return false;

      if (!this._hasTaskPoint()) {
        this._completionEvidence = 'catalog-marker';
        return true;
      }
      return false;
    },

    /**
     * 「这一节的目录项是哪一颗」—— 批次 20-I。
     *
     * 优先按章节号认（现场形状 `id="cur9000049294"`），拿不到章节号或目录里没有这颗时才退回
     * `.posCatalog_active`。退回那一支必须留着：OCS / 移动端布局下目录结构不一样，
     * 而 `_getCurrentChapterId()` 也可能只认得到一个 URL 兜底键。
     */
    _catalogItemForChapter: function () {
      var cid = '';
      try { cid = String(this._getCurrentChapterId() || ''); } catch (eCid) { cid = ''; }
      if (/^\d+$/.test(cid)) {
        try {
          var byId = document.getElementById('cur' + cid);
          if (byId) return byId;
        } catch (eById) {}
      }
      try {
        return document.querySelector('.posCatalog_select.posCatalog_active, .posCatalog_active');
      } catch (eAct) { return null; }
    },

    /**
     * 目录项上的「还有几个任务点没做」（`input.jobUnfinishCount`）。
     * 拿不到返回 NaN —— 调用方一律用 `> 0` 判，NaN 走"没有这份证据"，不当否决也不当放行。
     * ⚠️ 那颗 input **自己就是直接子节点**，`querySelector('.jobUnfinishCount')` 能找到它，
     *    但对 `<input>` 取文字的那套（`textOf()`/`innerText`）永远拿不到值（批次 14-B 同一族坑），
     *    所以这里只读 `.value`。
     */
    _catalogUnfinishedCount: function (item) {
      if (!item || !item.querySelector) return NaN;
      var n = null;
      try { n = item.querySelector('.jobUnfinishCount, input[name="jobUnfinishCount"]'); } catch (e) { return NaN; }
      if (!n) return NaN;
      var raw = String(n.value !== undefined && n.value !== null ? n.value : (n.getAttribute && n.getAttribute('value')) || '').trim();
      // 只认纯十进制整数：旧实现用 `replace(/[^0-9]/g,'')` 会把 "-1" 读成 1、
      // "1e2" 读成 12 —— 负号/科学计数法被吃掉就成了"凭空多出一条待办"。
      if (!/^\d+$/.test(raw)) return NaN;
      var num = Number(raw);
      return isNaN(num) ? NaN : num;
    },

    /**
     * 批次 510／队列 #321：把「这一节还有没有可做的任务点」这**同一件事**的两个状态源收敛成
     * 一种写法再放在一起看（AGENTS §2 第 18 条）。两侧原本不可比：
     *   · 帧内那一份是附件属性 —— `_getAttachmentWorkType` 给 `job` / `finished` / `not-job`；
     *   · 目录那一份是 `input.jobUnfinishCount` 的**整数或 NaN**（上面那枚只读 `.value` 的尺）。
     * 直接比会把「目录读不出」当成「目录说没有」（§2 第 12 条那一族），所以先各归一格，
     * 规范形四格 **全序** `work > unreadable > clear > no-evidence`：
     *   · `work` = 这一侧说还有可做的；`clear` = 这一侧说没有可做的；
     *   · `unreadable` = 这一侧有证据但读不出（NaN / 认不出的取值）—— **永远不许塌进 `clear`**；
     *   · `no-evidence` = 这一侧压根没在说话（目录里没有这一节）。
     * 对照格也四格各占一格：`agree` / `conflict` / `one-sided` / `unreadable`。
     * ⚠️ 这一枚**只说话、不改判**：推进顺序仍由 `_getAttachmentWorkType` 那份顺序仲裁
     *   （§2 第 5 / 第 8 条：顺序即仲裁，动它 = 高风险）。
     */
    _convergeTaskState: function (frameType, claimed, restudy) {
      var frame;
      if (frameType === 'job') frame = 'work';
      else if (frameType === 'finished') frame = restudy ? 'work' : 'clear';
      else if (frameType === 'not-job') frame = 'clear';
      else frame = 'unreadable';
      var catalog;
      if (claimed === null || claimed === undefined || claimed === '') catalog = 'no-evidence';
      else if (isNaN(Number(claimed))) catalog = 'unreadable';
      else catalog = Number(claimed) > 0 ? 'work' : 'clear';
      var cell;
      if (frame === 'unreadable' || catalog === 'unreadable') cell = 'unreadable';
      else if (frame === 'no-evidence' || catalog === 'no-evidence') cell = 'one-sided';
      else cell = frame === catalog ? 'agree' : 'conflict';
      return { frame: frame, catalog: catalog, cell: cell };
    },

    /**
     * P1（批次 248）：逐叶七态索引 —— **只读**，先不改变任何推进顺序。
     *
     * 用来把现在混在 `unfinished` 里的四类东西分开：
     *   conflict / has-work / locked / unreadable / completed / zero-task（外加 total）。
     * 判据优先级：conflict > has-work > locked > completed > zero-task > unreadable。
     * `zero-task` 只认**显式 0**；没有 input / NaN / 文字读不出都是 unreadable，不是 0。
     * ⚠️ 这一版只负责“读得回来”；nextUnit 仍走批次 246 的补刷，离开仍走原闸。
     */
    _catalogLeafStates: function (items, currentChapterId) {
      var list = [];
      try { list = Array.prototype.slice.call(items || []); } catch (e0) { list = []; }
      var counts = { conflict: 0, 'has-work': 0, locked: 0, unreadable: 0, completed: 0, 'zero-task': 0 };
      var rows = [];
      // 已截止叶的账要跨刷新（现场 2026-11-29：刷新后同一枚已截止练习卷又被点开一次）。
      // 存在 sessionStorage，页面加载后第一次扫目录时并回内存；只认带前缀的账，读不出就跳过。
      try {
        if (typeof sessionStorage !== 'undefined' && !this._closedQuizHydrated) {
          this._closedQuizHydrated = true;
          this._closedQuizLeafIds = this._closedQuizLeafIds || Object.create(null);
          var cid0 = '';
          try {
            if (typeof location !== 'undefined') {
              var m0 = String(location.href || '').match(/[?&]course[iI][dD]=(\d+)/);
              cid0 = m0 ? String(m0[1]) : '';
            }
          } catch (eCid0) { cid0 = ''; }
          var wantedKey = 'omitone:closed-quiz-leaves:' + (cid0 || 'nocourse');
          for (var si = 0; si < sessionStorage.length; si++) {
            var sk = '';
            try { sk = String(sessionStorage.key(si) || ''); } catch (eKey) { sk = ''; }
            if (sk !== wantedKey) continue;
            var saved = [];
            try { saved = JSON.parse(sessionStorage.getItem(sk) || '[]'); } catch (eParse) { saved = []; }
            if (Array.isArray(saved)) {
              for (var sj = 0; sj < saved.length; sj++) {
                if (saved[sj]) this._closedQuizLeafIds[String(saved[sj])] = Date.now();
              }
            }
          }
        }
      } catch (eHydrate) {}
      // 24 小时放弃名单里的任务点长在哪几枚目录叶上 —— 这些叶对我们是「没有可做的」。
      // 不这么标，P2 会反复点回同一枚已放弃的小节（现场 2026-11-28：视频进放弃名单后，
      // 节被交出去、下一拍又跳回同一节，整门课钉死）。`_isTaskGivenUp` 自带 24 小时窗口。
      var givenLeaves = {};
      try {
        if (typeof this._taskGiveUpMap === 'function') {
          var giveMap0 = this._taskGiveUpMap() || {};
          for (var gk in giveMap0) {
            var gr = giveMap0[gk];
            if (!gr || !gr.leaf) continue;
            if (typeof this._isTaskGivenUp === 'function' && !this._isTaskGivenUp(gk)) continue;
            givenLeaves[gr.leaf] = true;
          }
        }
      } catch (eGiven) { givenLeaves = {}; }
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        var rec = { id: '', text: '', state: 'unreadable', count: 'NaN' };
        try {
          rec.id = String(item.id || '');
          rec.text = textOf(item).slice(0, 120);
          var done = false;
          try { done = !!item.querySelector('.icon_Completed, .icon_completed'); } catch (eDone) { done = false; }
          var click = null;
          try { click = item.querySelector('.posCatalog_name[onclick*="getTeacherAjax"]'); } catch (eClick) { click = null; }
          // 锁定原话藏在 hover 提示里，`innerText` 读不到（现场 `catalog_points_er prepTips tipTime`
          // 与 `catalog_points_sa > prevHoverTips` 都是隐藏的），所以单独用 `textContent` 读一回；
          // 后者是先秦诸子这类「需完成之前闯关任务点才解锁」的目录叶（现场 75/76 节）。
          var tipText = '';
          try {
            var tipEl = item.querySelector('.catalog_points_er, .tipTime, .catalog_points_sa');
            if (tipEl) tipText = String(tipEl.textContent || tipEl.text || '').replace(/\s+/g, ' ').trim();
          } catch (eTip) { tipText = ''; }
          var pendingText = false;
          var yiZero = false;
          try {
            var yi = item.querySelector('.catalog_points_yi');
            if (yi) {
              var yiRaw = String(textOf(yi)).trim();
              var nums = yiRaw.match(/\d+/g) || [];
              for (var n = 0; n < nums.length; n++) if (Number(nums[n]) > 0) { pendingText = true; break; }
              // 显式 0 才认 zero-task；「0个待完成」这种带字的形状照样是显式 0。
              if (!pendingText && /^\d+$/.test(yiRaw) && Number(yiRaw) === 0) yiZero = true;
              else if (!pendingText && nums.length === 1 && Number(nums[0]) === 0) yiZero = true;
            }
          } catch (eYi) { pendingText = false; }
          var orangeNew = false;
          try {
            var orange = item.querySelector('.orangeNew');
            if (orange) {
              var ot = String(textOf(orange)).trim();
              if (/^\d+$/.test(ot) && Number(ot) > 0) orangeNew = true;
            }
          } catch (eOrange) { orangeNew = false; }
          var count = this._catalogUnfinishedCount(item);
          var countKnown = !isNaN(count);
          var hasWork = (countKnown && count > 0) || pendingText || orangeNew;
          var locked = /需完成之前闯关任务点|未解锁|暂未开放|已关闭|locked/i.test(String(item.className || '') + ' ' + rec.text + ' ' + tipText);
          // 「开放窗口已经过去」与「还没到开放时间」分开：前者不能再补，后者要等解锁。
          var expired = false;
          if (locked && tipText) {
            var wm = /至\s*(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(tipText);
            if (wm) {
              var endTs = new Date(Number(wm[1]), Number(wm[2]) - 1, Number(wm[3]),
                wm[4] ? Number(wm[4]) : 23, wm[5] ? Number(wm[5]) : 59, 59).getTime();
              expired = endTs > 0 && endTs < Date.now();
            }
          }
          if (done && hasWork) rec.state = 'conflict';
          else if (hasWork) rec.state = 'has-work';
          else if (locked) rec.state = 'locked';
          else if (done) rec.state = 'completed';
          else if (countKnown && count === 0) rec.state = 'zero-task';
          else if (yiZero) rec.state = 'zero-task';
          else rec.state = 'unreadable';
          rec.count = countKnown ? count : 'NaN';
          rec.done = done;
          rec.hasClick = !!click;
          rec.pendingText = pendingText;
          rec.locked = locked;
          rec.expired = expired;
          rec.tip = tipText.slice(0, 140);
          /**
           * P3 自愈：目录说这一节 0/已完成/锁定/读不出，但**当前页**已经挂出了
           * 未完成任务点（`_getChaoxingAttachments()` 非空且当前节未完成）——
           * 以页面上的活证据为准，把当前叶升成 has-work。只改索引读数，不改推进。
           */
          try {
            var isCurrent = currentChapterId && rec.id === 'cur' + String(currentChapterId);
            var weakState = rec.state === 'zero-task' || rec.state === 'completed' ||
              rec.state === 'locked' || rec.state === 'unreadable';
            if (isCurrent && weakState && typeof this._isCurrentCompleted === 'function' && !this._isCurrentCompleted()) {
              var atts = typeof this._getChaoxingAttachments === 'function' ? (this._getChaoxingAttachments() || []) : [];
              if (atts && atts.length) { rec.state = 'has-work'; rec.reason = 'current-attachments'; }
            }
          } catch (eCurrent) {}
          // 放弃名单覆盖自愈结果：这一叶唯一的任务点 24 小时内不再尝试，
          // 就按「没有可做的」交给选点与离开闸（否则会反复点回同一节）。
          try {
            if (givenLeaves[rec.id] && (rec.state === 'has-work' || rec.state === 'conflict')) {
              rec.state = 'zero-task';
              rec.reason = 'given-up';
            }
          } catch (eGivenRec) {}
          // 卷面自己说「已截止」的叶同理：不能再点回去（现场只剩一枚已截止练习卷时会来回蹦）。
          try {
            if (this._closedQuizLeafIds && this._closedQuizLeafIds[rec.id] &&
                (rec.state === 'has-work' || rec.state === 'conflict')) {
              rec.state = 'zero-task';
              rec.reason = 'quiz-closed';
            }
          } catch (eClosedLeaf) {}
        } catch (eRec) {
          rec.err = String(eRec && eRec.message || eRec).slice(0, 120);
        }
        counts[rec.state] = (counts[rec.state] || 0) + 1;
        rows.push(rec);
      }
      return { total: list.length, counts: counts, rows: rows };
    },


    /**
     * 批次 82-A：**整门课**还有没有小节没做完 ——「刷课的尽头」的判据，全程只读。
     *
     * 依据是现场量出来的（2026-11-16，一门 74 个小节的课，**74 个无一例外**）：
     *   已做完的小节 → 目录项里有 `.icon_Completed`（当前节之前 38 个，全是这一种）
     *   没做完的小节 → 只有 `.catalog_points_sa`（没开始，之后 35 个）
     *                 或 `.catalog_points_yi`（进行中，就是当前节）
     *   当前那一节还额外挂着 `input.jobUnfinishCount`（这一节自己还剩几个任务点）
     * 所以「这门课到尽头」= 目录读得到（`leaves>0`）**而且**一个不带 `icon_Completed` 的都没有。
     *
     * ⚠️ `ready:false` 只说明"这一页没有课程目录"（OCS 页 / 移动端布局 / 用户中心），
     *    调用方**不许**把它读成"这门课做完了" —— 读不到是没证据，不是有结论。
     *    这一条与 `_catalogUnfinishedCount` 返回 NaN 走同一把尺。
     * ⚠️ 目录只在**外层刷课页**上；`document` 读不到时再退一步问主帧文档，
     *    问的必须是 `_getMainDocument()`（裸读跨域帧的 `.document` 会把整拍吞掉，AGENTS §2.1）。
     */
    _catalogCourseScan: function () {
      var out = { ready: false, leaves: 0, unfinished: 0, activeLeft: NaN, courseId: '' };
      var docs = [];
      try { docs.push(document); } catch (eTop) { docs = []; }
      var mainDoc = null;
      try { mainDoc = this._getMainDocument(); } catch (eMain) { mainDoc = null; }
      if (mainDoc && docs.indexOf(mainDoc) === -1) docs.push(mainDoc);
      var items = null;
      for (var d = 0; d < docs.length && !items; d++) {
        try { items = docs[d].querySelectorAll('.posCatalog_select:not(.firstLayer)'); } catch (eQ) { items = null; }
        if (items && !items.length) items = null;
      }
      if (!items || !items.length) return out;
      try {
        var idxChapter = '';
        try { idxChapter = String(this._getCurrentChapterId() || ''); } catch (eIdxCh) { idxChapter = ''; }
        out.index = this._catalogLeafStates(items, idxChapter);
        var idxNow = Date.now();
        if (!this._catalogIndexLogAt || idxNow - this._catalogIndexLogAt > 30000) {
          this._catalogIndexLogAt = idxNow;
          emitRuntimeLog('info', 'catalog index summary', {
            total: out.index.total,
            conflict: out.index.counts.conflict || 0,
            'has-work': out.index.counts['has-work'] || 0,
            locked: out.index.counts.locked || 0,
            unreadable: out.index.counts.unreadable || 0,
            completed: out.index.counts.completed || 0,
            'zero-task': out.index.counts['zero-task'] || 0
          });
        }
      } catch (eIdx) {
        out.index = { err: String(eIdx && eIdx.message || eIdx).slice(0, 120) };
      }
      for (var i = 0; i < items.length; i++) {
        out.leaves++;
        var done = false;
        try { done = !!items[i].querySelector('.icon_Completed'); } catch (eC) { done = false; }
        if (!done) out.unfinished++;
      }
      out.ready = out.leaves > 0;
      var cur = null;
      try { cur = this._catalogItemForChapter(); } catch (eCur) { cur = null; }
      out.activeLeft = this._catalogUnfinishedCount(cur);
      // 课程号优先读站点自己埋的隐藏字段 `#curCourseId`（现场实测这一页上有
      // `curCourseId / curChapterId / curCpi / curClazzId` 七枚）—— 它比从地址栏刨靠谱：
      // 换课、带 `&ut=s`、从站内其它入口进来，地址那一族参数不一定齐。
      var cidRaw = '';
      var cidIn = null;
      try { cidIn = document.getElementById('curCourseId'); } catch (eId) { cidIn = null; }
      try {
        cidRaw = cidIn && cidIn.value !== undefined && cidIn.value !== null ? String(cidIn.value) : '';
      } catch (eV) { cidRaw = ''; }
      if (!/^\d+$/.test(cidRaw.replace(/\s+/g, ''))) {
        try {
          cidRaw = String((String(location.href || '').match(/[?&]course[iI][dD]=(\d+)/) || [])[1] || '');
        } catch (eRe) { cidRaw = ''; }
      }
      cidRaw = cidRaw.replace(/\s+/g, '');
      out.courseId = /^\d+$/.test(cidRaw) ? cidRaw : '';
      return out;
    },

    _skipIfCompleted: function () {
      if (this.configs.restudy) {
        var now = Date.now();
        if (!this._restudySkipNoticeAt || now - this._restudySkipNoticeAt > 5000) {
          this._restudySkipNoticeAt = now;
          emitRuntimeLog('info', 'restudy enabled, skip-completed disabled');
        }
        return false;
      }
      if (!this._isCurrentCompleted()) return false;
      // ⚠️ 交卷结果还没回来时绝不跳章。实测（2026-11-10 日志）：
      // `skip completed` 与点「下一节」发生在同一秒，20 毫秒后才出现 `quiz submit finished`
      // —— 平台还没处理完提交，页面就被推走了，用户看到的就是「题没答/没交上」。
      // 等提交结束（或 quizSubmitWaitMs 超时）再走正常完成判定。
      if (this._quizSubmitPending) return false;
      if (this._switchToNextLearningCard('skip-completed')) return true;
      console.log('%c[Omitone] skip completed: ' + this._getCurrentTitle(), 'color:#FF9800');
      // 批次 11-B：这一句以前只有 `{title, by}` —— 用户问「怎么说已完成了？」时，
      // 日志本身答不上来。现在把**判成完成的当场依据**一起落盘（全部只读取证，判据没动）。
      emitRuntimeLog('info', 'skip completed', Object.assign(
        { title: this._getCurrentTitle(), by: this._completionEvidence || 'unknown' },
        this._skipCompletedEvidence()
      ));
      this._dismissPopups();
      this.nextUnit();
      return true;
    },

    _hasTaskPoint: function () {
      var frame = this._getMainFrame();
      if (!frame) {
        // 没有主帧（OCS / 移动端布局）：这一族的课程内容是直接挂在**顶层页**上的，
        // 所以把同一套判据改挂到 `document` 上探测，而不是"无脑 true / 无脑 false"。
        var bareHit = null;
        try {
          bareHit = document.querySelector(
            '.ans-job-icon, .ans-task-icon, .taskPoint, .ans-job-num, ' +
            '#panView, .fileBox, .pageNum, #pageNumber'
          );
        } catch (eBare) { bareHit = null; }
        if (bareHit) return true;

        var bareActive = this._catalogItemForChapter();
        // ⚠️ `catalog_points_*` 一整族的文案是「N个待完成任务点」（批次 20-I 现场量的），
        //    所以它在这儿算**有任务点** —— 与 `_isCurrentCompleted` 末段同一口径，不许反过来读。
        if (bareActive && bareActive.querySelector('[class*="catalog_points"]')) return true;
        if (bareActive && this._catalogUnfinishedCount(bareActive) > 0) return true;

        var bareText = '';
        try { bareText = textOf(document.body); } catch (eBareText) { bareText = ''; }
        if (bareText.indexOf('任务点') !== -1) return true;
        // 三种探测都没命中时**保守返回 true**（=「认不出就当有任务点」）。
        //
        // 为什么必须保守：这个返回值同时喂三条跳过出口 ——
        //   ① `_isCurrentCompleted()` 末行的 `return !this._hasTaskPoint()`
        //      → `_skipIfCompleted()` → `nextUnit()`，整节直接翻过去；
        //   ② `_runTick` 尾部的 `_isTextOnly() && !_hasTaskPoint()` 跳过分支；
        //   ③ 62-tasks-run.js `_locateDocumentTask` 的 `worthHandling(doc)`
        //      —— 判 false 就不接管文档任务，PDF.js / 翻页文档整族没人管。
        // 返回 false 的含义是**肯定的**「这一页没有任务点」，可我们其实什么都没认出来
        // （`_getMainFrame()` 为空时，任务点 markup 常在读不到的子帧 / 延迟渲染的容器里）。
        // 把"判不出"写成"没有"，就是静默跳过 —— 用户看到的「所有题目都被跳过」（2026-11-10）。
        //
        // 那空节谁来推进？不能靠这里 —— **空节的前进只允许走 `_tryAdvanceIdleSection`**，
        // 那条自带时间窗（`_idleEmptySince` 要连续空够时长）和日志（`study no runnable job`
        // 有节流），是"能解释、可恢复"的出口；本方法没有"观察了几秒"的概念，
        // 每一帧都是当场判断，一旦判错就是立刻跳走、无窗、无声。
        // 宁可慢一点、空转几秒有日志，也不能听见什么都没说就翻页。
        return true;
      }

      var doc = this._getMainDocument();
      if (!doc) return true;   // 主帧在、但跨域读不到 —— 必须保守

      var catalogItem = this._catalogItemForChapter();
      // 同上：`catalog_points_*` 与 `jobUnfinishCount>0` 都是平台在说"这一节还有任务点没做"。
      // 按章节号认（`#cur<chapterId>`），不认 `.posCatalog_active` —— 后者切章节时会慢半拍，
      // 拿上一节的标记给这一节作证就是这个函数最容易漏的一类误判。
      if (catalogItem && catalogItem.querySelector('[class*="catalog_points"]')) return true;
      if (catalogItem && this._catalogUnfinishedCount(catalogItem) > 0) return true;
      if (doc.querySelector('.ans-job-icon, .ans-task-icon, .taskPoint, .ans-job-num, [class*="task"], [class*="job"]')) return true;
      if (textOf(doc.body).indexOf('任务点') !== -1) return true;
      return false;
    },

    _classifyTaskFrame: function (frame) {
      if (!frame) return null;
      var src = String(frame.getAttribute("src") || frame.src || "");
      var shadowSrc = String(frame.getAttribute("_src") || "");
      var dataText = String(frame.getAttribute("data") || "");
      var frameClass = String(frame.className || "");
      var wrap = frame.parentElement;
      var wrapClass = String((wrap && wrap.className) || "");

      // 显式 "job":false 表示这不是任务点（老师没把它设为任务点）——
      // 直接跳过，别再靠类名去推断。与 _getAttachmentWorkType 同一条判据，
      // 来自开源实现 cxmooc-tools 的 CxTask（`if (taskinfo.job) ... else 视为已完成`）。
      // 不加这一道，"不被要求完成的视频"仍会被当成任务点反复处理。
      if (/"job"\s*:\s*false/i.test(dataText)) return null;

      var hasTaskMarker = !!(wrap && wrap.querySelector('.ans-job-icon, .ans-task-icon, .task-condition, [aria-label*="任务点"], [aria-label*="未完成"]'));
      var explicitJob = !!frame.getAttribute('jobid') || /"job"\s*:\s*true|"isPassed"\s*:\s*false/i.test(dataText);
      var isTask = frameClass.indexOf("ans-attach") !== -1 ||
        frameClass.indexOf("insertvideo") !== -1 ||
        frameClass.indexOf("insertaudio") !== -1 ||
        frameClass.indexOf("insertdoc") !== -1 ||
        wrapClass.indexOf("ans-attach-ct") !== -1 ||
        !!(wrap && wrap.querySelector(".ans-job-icon"));
      if (!isTask) return null;

      var type = "other";
      var taskHint = [src, shadowSrc, dataText].join(" ");
      if (/api\/work|work\/do(Home)?Work|exam\/test|reVersionTestStartNew|selectWorkQuestion|workid|worktype|jobid\":\"work-|jobid=work-/i.test(taskHint)) type = "quiz";
      // insertaudio 是独立的音频任务点模块，早期只认 insertvideo，音频帧会被判成 other 而跳过
      else if (frameClass.indexOf("insertvideo") !== -1 || frameClass.indexOf("insertaudio") !== -1 || /video|audio|ananas\/modules\/(?:video|audio)/i.test(src)) type = "video";
      else if (frameClass.indexOf("insertdoc") !== -1 || /modules\/(?:doc|docx|ppt|pptx|pdf|innerbook)/i.test(src)) type = "document";

      var finished = false;
      if (wrap) {
        // ⚠️ 批次 20-I：这里原先还认 `.catalog_points_yi` 当"这个任务点已完成"。
        //   现场（用户正在刷的这门课，逐帧量过）：任务盒里**从来没有**这个 class ——
        //   它只长在**目录项**上，那句文案是「N个待完成任务点」，意思正好相反。
        //   留着它就是等哪天目录 DOM 挪进卡片、把没做完的任务点直接判成做完。
        finished = wrap.classList.contains("ans-job-finished") ||
          !!wrap.querySelector(".job-color, .ans-job-finished");
      }

      var doc = null;
      try {
        doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document) || null;
        if (!finished && doc && doc.querySelector(".ans-job-finished, .job-color")) finished = true;
      } catch (e) {}

      return {
        frame: frame,
        wrap: wrap,
        doc: doc,
        src: src,
        shadowSrc: shadowSrc,
        dataText: dataText,
        type: type,
        finished: finished,
        hasTaskMarker: hasTaskMarker || explicitJob
      };
    },

    _collectVisibleTaskFrames: function () {
      var tasks = [];
      var doc = this._getMainDocument();
      if (!doc) return tasks;

      this._walkFrames(doc, function (frame) {
        var task = this._classifyTaskFrame(frame);
        if (!task) return;
        if (!visible(frame) && !(task.wrap && visible(task.wrap))) return;
        task.orderIndex = tasks.length;
        tasks.push(task);
      }.bind(this), 0);

      tasks.sort(function (a, b) {
        var markerDiff = Number(!!b.hasTaskMarker) - Number(!!a.hasTaskMarker);
        if (markerDiff) return markerDiff;
        return Number(a.orderIndex || 0) - Number(b.orderIndex || 0);
      });

      return tasks;
    },

    _getChaoxingAttachments: function () {
      var chapterId = this._getCurrentChapterId();
      var filterByChapter = function (attachments) {
        if (!attachments || !attachments.length || !chapterId) return attachments || [];
        var matched = attachments.filter(function (attachment) {
          var otherInfo = String((attachment && attachment.otherInfo) || '');
          var m = otherInfo.match(/nodeId_(\d+)/i);
          if (m && m[1]) return String(m[1]) === chapterId;
          return false;
        });
        return matched.length ? matched : attachments;
      };

      try {
        if (Array.isArray(window.attachments) && window.attachments.length) return filterByChapter(window.attachments);
      } catch (e) {}

      var mainWin = this._getMainWindow();
      try {
        if (mainWin && Array.isArray(mainWin.attachments) && mainWin.attachments.length) return filterByChapter(mainWin.attachments);
      } catch (e2) {}

      try {
        if (mainWin && mainWin.mArg && Array.isArray(mainWin.mArg.attachments) && mainWin.mArg.attachments.length) {
          return filterByChapter(mainWin.mArg.attachments);
        }
      } catch (e3) {}

      return [];
    },

    _getChaoxingFrameData: function (frame, win) {
      var direct = '';
      try { direct = frame ? (frame.getAttribute('data') || '') : ''; } catch (e) {}
      if (direct) return this._safeJsonParse(direct, {});

      try {
        var parentFrame = win && win.parent && win.parent.frameElement;
        if (parentFrame) {
          var parentData = parentFrame.getAttribute('data') || '';
          if (parentData) return this._safeJsonParse(parentData, {});
        }
      } catch (e2) {}

      return {};
    },

    /**
     * 沿**祖先帧链**找这个帧所属任务点的 jobid。
     *
     * 为什么必须有（现场故障，实测日志）：真实页面上「带 jobid 的帧」和
     * 「带题目（`.TiMu`）的帧」**不是同一个帧**，而是分在三层：
     *
     *   /ananas/modules/work/index.html?…          ← 有 data（jobid / _jobid），没有 .TiMu
     *     └─ /mooc-ans/api/work?api=1&workId=…     ← data 为【空】，也没有 .TiMu
     *          └─ /mooc-ans/work/doHomeWorkNew?…   ← 有 .TiMu（整卷题目），data 也是空
     *
     * `_searchChaoxingJobOcs` 只认「本帧自己的 `data`」，
     * 于是带 jobid 的那层被"没有 .TiMu"挡掉、有 .TiMu 的那层被"没有 jobid"挡掉 ——
     * **每一层都被 continue，一个任务点都匹配不到**。
     * 后果不是"报错"，而是它认为"本页没有任务点"→ `nextUnit()` 直接跳过整章，
     * 用户看到的就是「两个单元测试只做了第一个，第二个连试都没试」。
     *
     * 所以取不到本层 jobid 时，往上找——jobid 挂在祖先帧的 `data` 上。
     */
    _findJobIdInAncestorFrames: function (win) {
      try {
        var cur = win;
        for (var depth = 0; depth < 6 && cur; depth++) {
          var el = null;
          try { el = cur.frameElement; } catch (eFrame) { el = null; }
          if (!el) break;

          var id = '';
          try {
            id = String(el.getAttribute('jobid') || el.getAttribute('_jobid') || '');
            if (!id) {
              var parsed = this._safeJsonParse(el.getAttribute('data') || '', null);
              id = String((parsed && (parsed.jobid || parsed._jobid)) || '');
            }
          } catch (eAttr) {}
          if (id) return id;

          // 同一层容器上还可能挂着 jobid（任务点外层 `.ans-attach-ct` 常把 jobid
          // 写在 **div 上**而不是 iframe 的 data 里）。
          //
          // ⚠️ **必须先看容器自己。** 原先这里只写 `wrap.querySelector('[jobid]')` ——
          // 而 **`querySelector` 只找后代、永远返回不了 `wrap` 自己**，
          // 于是下面那个 `holder === wrap` 条件**不可达**：「jobid 在容器 div 上」
          // 这条路径**完全没生效**。
          // 实测（e2e 的 `/two-quizzes-divjob` 变体场景）：`ancestorJobId` 恒为空串 →
          // `_searchChaoxingJobOcs` 返回 null → **整章被静默跳过** ——
          // 与用户报过的「两个大题目只做第一个」症状一模一样。
          //
          // ⚠️ 这里必须**确认这个 jobid 属于我们这一帧**：只接受
          //   「容器自己」或「包含本帧的元素」，否则会在一个容器里塞了两个任务点时
          //   把**兄弟任务点的 jobid** 当成本帧的身份 —— 那会让插件去跑错的任务点，
          //   比"匹配不到"严重得多（匹配不到只是漏做，绑错是**做错**）。
          try {
            var wrap = el.parentElement;
            var holder = null;

            // ① 容器**自己**身上的 jobid / _jobid / data.jobid
            if (wrap && wrap.getAttribute) {
              var ownId = String(wrap.getAttribute('jobid') || wrap.getAttribute('_jobid') || '');
              if (!ownId) {
                var wrapData = this._safeJsonParse(wrap.getAttribute('data') || '', null);
                ownId = String((wrapData && (wrapData.jobid || wrapData._jobid)) || '');
              }
              if (ownId) holder = wrap;
            }

            // ② 容器**后代**里的 jobid 承载元素（要它包着本帧才算数）
            if (!holder && wrap && wrap.querySelector) {
              holder = wrap.querySelector('[jobid], [data*="jobid"]');
            }

            var belongsToThisFrame = !!holder && (holder === wrap || (holder.contains && holder.contains(el)));
            if (holder && holder !== el && belongsToThisFrame) {
              var hid = String(holder.getAttribute('jobid') || holder.getAttribute('_jobid') || '');
              if (!hid) {
                var hp = this._safeJsonParse(holder.getAttribute('data') || '', null);
                hid = String((hp && (hp.jobid || hp._jobid)) || '');
              }
              if (hid) return hid;
            }
          } catch (eWrap) {}

          try { cur = cur.parent; } catch (eUp) { break; }
        }
      } catch (e) {}
      return '';
    },

    _detectChaoxingJobElements: function (doc) {
      if (!doc || !doc.querySelector) return null;
      var videojs = doc.querySelector('#video, #audio, .video-js, #video_html5_api');
      // ⚠️ 「像题即题」的老判据（`doc.querySelector(_quizDetectorSelector)`）已换掉：
      //    那串类名里的 `.question-content` / `.answerOption` 在课件帧与文档帧里同样出现，
      //    于是一个轮盘 PPT 帧被判成 quiz、阅读链路永远轮不到（2026-11-10「刷 PPT 报废」）。
      //    现在问的是「这页真抠得出题、且题里有能填的控件」吗 —— 见 `_documentHasQuiz`。
      var quiz = this._documentHasQuiz(doc);
      // ⚠️ `quiz` 与 `quizLike` 是**两个不同的问题**，别合并：
      //   `quiz` = 「这帧是什么任务」（判类型，走 `_kindFromChaoxingElements` 那一份顺序）；
      //   `quizLike` = 「这帧值不值得进 jobid 匹配」（准入闸的弱信号，整页扫通用类名）。
      //   只留 `quiz` 那一个信号当闸会把**认不出作答控件的真卷子整帧拒掉** ——
      //   三层嵌套的卷子（jobid 在外层、`.TiMu` 在内层）就是这么被静默漏掉的形状，
      //   实测把 2026-10-17 那份故障夹具全线改红过（2026-11-10 批次 2）。
      //   准入闸宁可宽：判错类型的代价是"多看一眼"，判不进门的代价是"整章跳过"。
      var quizLike = !!doc.querySelector(this._quizDetectorSelector);
      // 投票封面（`ananas/modules/zt/vote`）：框里只有图标与标题，选项要在平台
      // 自己点开之后才出现在顶层 `#voteIframe` 里 —— 上面任何一条 DOM 信号都照不到它，
      // 于是整帧被准入闸拒掉、连 jobid 都不匹配（2026-11-11 真页实测）。
      var vote = !!doc.querySelector('.ans-cmp-iconVote');
      var read = doc.querySelector('#img.imglook, .imglook#img');
      var readV2 = doc.querySelector('.readInfo');
      var pptWithAudio = doc.querySelector('.swiper-container');
      var hyperlink = doc.querySelector('#hyperlink');
      var timereader = doc.querySelector('iframe[name="bookifame"][src*="timing"]');
      var documentJob = doc.querySelector('#panView, .fileBox, .pageNum, #docContainer, .docBox');

      if (!(videojs || quiz || quizLike || vote || read || readV2 || pptWithAudio || hyperlink || timereader || documentJob)) return null;

      return {
        videojs: videojs,
        quiz: quiz,
        quizLike: quizLike,
        vote: vote,
        read: read,
        readV2: readV2,
        pptWithAudio: pptWithAudio,
        hyperlink: hyperlink,
        timereader: timereader,
        documentJob: documentJob
      };
    },

    _matchChaoxingAttachment: function (attachments, frameData) {
      if (!attachments || !attachments.length || !frameData) return null;
      var targetJobId = frameData.jobid || frameData._jobid;
      var targetObjectId = frameData.objectid || frameData.objectId;

      for (var i = 0; i < attachments.length; i++) {
        var attachment = attachments[i];
        if (!attachment) continue;
        var attachmentJobId = attachment.jobid || (attachment.property && attachment.property._jobid);
        if (targetJobId && attachmentJobId && String(targetJobId) === String(attachmentJobId)) {
          return attachment;
        }
        var attachmentObjectId = attachment.objectId || (attachment.property && attachment.property.objectid);
        if (!targetJobId && targetObjectId && attachmentObjectId && String(targetObjectId) === String(attachmentObjectId)) {
          return attachment;
        }
      }

      return null;
    },

    _getChaoxingJobName: function (attachment) {
      if (!attachment) return '未知任务点';
      var property = attachment.property || {};
      return property.name || property.title || (property.bookname ? property.bookname + (property.author || '') : '') || '未知任务点';
    },

    _getAttachmentWorkType: function (attachment) {
      if (!attachment) return 'not-job';

      var property = attachment.property || {};
      var module = String(property.module || attachment.module || '').toLowerCase();
      var type = String(property.type || attachment.type || '').toLowerCase();

      // ⚠️ isPassed 必须排在 job 前面。
      // 两者同时为真（任务点已通过）时，如果先判 job 就会返回 'job'，
      // 调用点看到 'job' 就直接开跑 —— 于是**已经完成的任务点被重做一遍**，
      // 长视频尤其致命（等于白播一整遍）。返回 'finished' 才会被跳过，
      // 而"重学模式"（restudy）本来就会把 'finished' 也当作要重做。
      if (attachment.isPassed === true) return 'finished';
      if (attachment.job === true) return 'job';

      // ⚠️ 显式 job:false 必须在这里就返回，**不能**落到下面的"按模块名推断"。
      // 老师没把某个视频/文档设为任务点时，接口给的就是 job:false ——
      // 它和"字段缺失"是两件事，但我们旧代码一律继续往下推断成 job，
      // 结果就是去"完成"一个根本不需要完成的任务点，白白耗时间。
      //
      // 这条判据来自开源实现 cxmooc-tools（src/mooc/chaoxing/task.ts）：
      //   if (this.taskinfo.job) { this.done = false } else { this.done = true }
      // 即"没有 job 标记就当作已完成、不处理"。
      var jobFlag = attachment.job !== undefined ? attachment.job : property.job;
      if (jobFlag === false || jobFlag === 0 || String(jobFlag).toLowerCase() === 'false') {
        return 'not-job';
      }

      // 到这里说明 job 字段缺失（超星部分接口确实不带），才允许按模块名推断。
      // 只列**确定是任务点**的模块，不要把 insertimage 加进来：
      // 图片大多是正文内容而非任务点，推断成任务点会让插件去"处理"一堆纯展示的图片。
      if (/insertdoc|insertreadv2|insertvideo|insertaudio|work|exam|quiz|book|link/.test(module)) return 'job';
      // 扩展名要允许**不带前导点**：学习通的 property.type 常见写法是 "ppt"/"mp4" 而不是 ".ppt"，
      // 旧正则 `\.(ppt|…)$` 只认带点的写法，这两种任务点会被判成 not-job 直接漏掉。
      if (/(?:^|\.)(?:ppt|pptx|pdf|doc|docx|mp4|m3u8|avi|mp3|m4a|jpg|jpeg|png)$/.test(type)) return 'job';
      if (attachment.jobid || property.jobid || property._jobid || attachment.objectId || property.objectid) return 'job';

      return 'not-job';
    },

    /**
     * 附件元数据 → 任务类型。这份映射现在**只此一份**（`_buildAttachmentOnlyJob` 与
     * 任务类型仲裁 `_kindFromChaoxingElements` 共用）—— 以前它在附件构造里手写一遍、
     * 在 OCS 路由旁又各写一遍，改顺序时必然只改到其中一份。
     *
     * 返回空串 = 附件说不出这是什么任务，调用方据此回落到 DOM 判据。
     *
     * ⚠️ 这一族的粒度只到 `read`：`insertdoc` / ppt / pdf / doc / 图片在附件里都是
     *    「一个文档」，究竟是图片阅读、轮盘 PPT 还是翻页文档只有 DOM 知道 ——
     *    `_runChaoxingReadJob` 对这三种走**不同翻页器**，所以 read 家族的具体 flavour
     *    要留给 DOM 定（见 `_kindFromChaoxingElements` 的注释）。
     */
    _kindFromAttachment: function (attachment) {
      if (!attachment) return '';
      var property = attachment.property || {};
      var module = String(property.module || attachment.module || '').toLowerCase();
      var type = String(property.type || attachment.type || '').toLowerCase();

      // 专题阅读 readV2（2026-11-25 现场：最后一节卡了 99 拍）：附件 module 是
      // `insertreadV2`，DOM 只有一张「点击去阅读」预览卡，没有 #img.imglook / panView。
      // 它必须单独占一型：完成动作是站点 `.readInfo` 点击后的 `finishJob(jobid)`，
      // 和普通图片/PDF 阅读器不是同一条翻页链。
      if (/insertreadv2/.test(module)) return 'readv2';
      if (/insertdoc/.test(module) || /(?:^|\.)(?:ppt|pptx|pdf|doc|docx)$/.test(type)) return 'read';
      // 音频任务点走的是同一套媒体流程（_playChaoxingMediaJob 本身已支持 audio 元素），
      // 早期只认 insertvideo，insertaudio 会掉到「说不出」然后被整条丢弃
      if (/insertvideo|insertaudio/.test(module) || /(?:^|\.)(?:mp4|m3u8|avi|mp3|m4a)$/.test(type) || /video|audio/.test(type)) return 'video';
      // 投票任务点（2026-11-11 实测章节 9000049220 的唯一未完成点）：附件是
      // `module:"insertvote"` + `type:"vote"` + `job:true`。这里原先说不出类型，
      // 于是既不建 job、也不进「认不出」的那条去重日志之外的任何分支 ——
      // 整节只剩这一个未完成任务盒，「下一节」被平台拦下 → 去学习 → 回到同一章，
      // 表现为 study finished → next unit → 任务点未完成 的死循环。
      // ⚠️ 必须排在 work|exam|quiz 之前：投票页渲染出来的就是「答题」（有单选题），
      //    让 quiz 族先抢会把它送去接 AI 答题，而投票只要随手投一项。
      if (/insertvote/.test(module) || /^vote$/.test(type) || /(?:^|\/)vote(?:\/|$)/.test(type)) return 'vote';
      if (/work|exam|quiz/.test(module)) return 'quiz';
      // 图片任务点：打开看一眼即可，按「阅读」处理
      if (/insertimage/.test(module) || /^(?:image|jpg|jpeg|png|gif|webp)/.test(type)) return 'read';
      return '';
    },

    /**
     * 任务类型仲裁的**唯一一处顺序**（2026-11-10）。调用方拿到 kind 之后按 kind 分派，
     * 不许再各自按 `found.xxx` / `elements.xxx` 布尔位重排一遍 ——
     * 仲裁与路由留两份顺序，下一次改顺序必然只改到其中一份。
     *
     * 顺序（固定）：
     *   ① 附件元数据 —— 「这个任务点是什么」的权威来源。卷子常常渲染在
     *      本帧抠不到题的那一层（三层嵌套的 jobid 场景），只有附件说得出 quiz；
     *   ②..⑧ DOM，从最具体到最兜底：
     *      videojs → quiz → vote → read → ppt-audio → timereader → hyperlink → document。
     *      （`document` 是兜底，绝不能排在 ppt/timereader 之前 —— 它那些类名太通用。）
     *
     * 唯一的例外是 read 家族：附件那份映射只说得出 `read`，分不清图片阅读 /
     * 轮盘 PPT / 翻页文档，而这三种在 `_runChaoxingReadJob` 里走不同翻页器，
     * 所以 read 家族让 DOM 的具体 flavour 赢；跨家族（video / quiz）仍以附件为准。
     */
    _kindFromChaoxingElements: function (elements, attachment, doc) {
      var fromAttachment = this._kindFromAttachment(attachment);
      var fromDom = '';
      if (elements) {
        if (elements.videojs) fromDom = 'video';
        else if (elements.quiz) fromDom = 'quiz';
        else if (elements.vote) fromDom = 'vote';
        else if (elements.readV2) fromDom = 'readv2';
        else if (elements.read) fromDom = 'read';
        else if (elements.pptWithAudio) fromDom = 'ppt-audio';
        else if (elements.timereader) fromDom = 'timereader';
        else if (elements.hyperlink) fromDom = 'hyperlink';
        else if (elements.documentJob || elements.pagedDoc) fromDom = 'document';
      } else if (doc) {
        // 调用方只给了文档、没有探测包：用**同一个**判据现算一次。
        // 顺序只留一份、判据也只留一份，别在调用方再手抄一遍 DOM 探测。
        if (this._documentHasQuiz(doc)) fromDom = 'quiz';
      }

      if (fromAttachment && fromAttachment !== 'read') return fromAttachment;
      return fromDom || fromAttachment || '';
    },

    _buildAttachmentOnlyJob: function (attachment) {
      if (!attachment) return null;
      var property = attachment.property || {};
      var module = String(property.module || attachment.module || '').toLowerCase();
      var type = String(property.type || attachment.type || '').toLowerCase();

      // 与 _getAttachmentWorkType 同一条判据：显式 job:false 表示老师没把它设为任务点。
      // 这里也必须挡一道 —— 否则调用方若没先过滤，仍然会造出一个"要去做"的任务。
      // ⚠️ 这道闸门留在本方法里，不进 `_kindFromAttachment`：映射只管「是什么」，
      //    「要不要做」不是它的职责（仲裁时 job:false 的附件同样要说得出类型）。
      var jobFlag = attachment.job !== undefined ? attachment.job : property.job;
      if (jobFlag === false || jobFlag === 0 || String(jobFlag).toLowerCase() === 'false') {
        return null;
      }

      var kind = this._kindFromAttachment(attachment);
      if (!kind) {
        // 讨论任务点说不出 kind 是设计如此（`insertbbs` 既不是视频也不是阅读/测验），
        // 它归讨论域那条独立 tick 链管 —— 原先这里和"真认不出类型"共用一句
        // 「unsupported task point type, skipped」，把"换了人做"报成"没人做"，
        // 而任务盒名字里没有「讨论」二字的那一族看起来就像被无声跳过了（批次 29，
        // 与准入闸「讨论任务点…由讨论链路处理」那条原因同一个口径）。
        if (this._isDiscussionAttachment(attachment)) {
          this._logDiscussionHandoffOnce(attachment);
          return null;
        }
        // 不要静默丢弃：任务点被无声跳过时，用户只能看到"这个任务点没做"，
        // 完全无从判断是识别失败还是不支持的题型。这里留一条去重日志。
        this._logUnsupportedJobOnce(module, type);
        return null;
      }

      return {
        frame: null,
        win: null,
        doc: null,
        attachment: attachment,
        kind: kind,
        workType: this._getAttachmentWorkType(attachment),
        name: this._getChaoxingJobName(attachment),
        jobid: attachment.jobid || property._jobid || property.jobid || '',
        objectid: attachment.objectId || property.objectid || '',
        hasTaskMarker: !!attachment.job,
        visible: true,
        synthetic: 'attachment'
      };
    },

    _resolveJobFrame: function (job) {
      if (!job) return job;
      if (job.frame && job.win && job.doc) return job;

      var targetJobId = String(job.jobid || (job.attachment && (job.attachment.jobid || (job.attachment.property && job.attachment.property._jobid))) || '');
      var targetObjectId = String(job.objectid || (job.attachment && (job.attachment.objectId || (job.attachment.property && job.attachment.property.objectid))) || '');
      var found = null;

      this._walkFrames(document, function (frame) {
        if (found) return;
        var win = null;
        var doc = null;
        try {
          win = frame.contentWindow || null;
          doc = frame.contentDocument || (win && win.document) || null;
        } catch (e) {}
        var frameData = this._getChaoxingFrameData(frame, win);
        var frameJobId = String(frameData.jobid || frameData._jobid || frame.getAttribute('jobid') || frame.getAttribute('_jobid') || '');
        // ⚠️ 和 `_findJobIdInAncestorFrames` **保持一致**：jobid 可能挂在任务点外层容器
        //    （`.ans-attach-ct`）上，只在本帧的 `data` / 属性里找会漏。
        //    漏的后果不是"匹配不到"，而是**匹配上了却反查不回帧** ——
        //    `_runChaoxingJob` 靠这里拿 `job.doc`，拿不到就"跑不起来"（e2e 变体场景实测）。
        if (!frameJobId && win) {
          try { frameJobId = String(this._findJobIdInAncestorFrames(win) || ''); } catch (eAnc) {}
        }
        var frameObjectId = String(frameData.objectid || frameData.objectId || frame.getAttribute('objectid') || '');

        if (targetJobId && frameJobId && targetJobId === frameJobId) {
          found = { frame: frame, win: win, doc: doc };
          return;
        }
        if (!targetJobId && targetObjectId && frameObjectId && targetObjectId === frameObjectId) {
          found = { frame: frame, win: win, doc: doc };
        }
      }.bind(this), 0);

      if (found) {
        job.frame = found.frame;
        job.win = found.win;
        job.doc = found.doc;
      }
      return job;
    },

    _isJobAlreadySearched: function (job, searchedJobs) {
      if (!job || !searchedJobs || !searchedJobs.length) return false;
      var mid = (job.attachment && job.attachment.property && job.attachment.property.mid) || '';
      var fingerprint = String(mid || job.jobid || job.name || '');
      if (!fingerprint) return false;
      return searchedJobs.some(function (item) {
        return String(item.mid || item.jobid || item.name || '') === fingerprint;
      });
    },

    _getAttachmentFingerprint: function (attachments) {
      if (!attachments || !attachments.length) return '';
      return attachments.map(function (attachment) {
        if (!attachment) return '';
        var property = attachment.property || {};
        return [
          attachment.jobid || property._jobid || property.jobid || '',
          attachment.mid || property.mid || '',
          attachment.objectId || property.objectid || '',
          property.name || ''
        ].join(':');
      }).join('|');
    },

    _buildSyntheticChaoxingJob: function (frame, win, doc, elements) {
      if (!frame || !elements) return null;
      var frameData = this._getChaoxingFrameData(frame, win);
      // 仲裁只走 `_kindFromChaoxingElements` 这一份顺序。这里没有附件可问 ——
      // 会落到「合成型任务」这条构造路径，正是因为附件清单里没匹配上它。
      var kind = this._kindFromChaoxingElements(elements, null, doc) || 'other';

      var wrap = frame.parentElement;
      // 批次 20-I：`.catalog_points_yi` 已从"已完成"判据里去掉 —— 它只长在目录项上、
      // 文案是「N个待完成任务点」（任务盒里现场量到 0 个），当完成证据是反的。
      var finished = !!(wrap && wrap.querySelector('.job-color, .ans-job-finished'));
      var name = frameData.name || frame.getAttribute('title') || this._getCurrentTitle() || '未知任务点';
      return {
        frame: frame,
        win: win,
        doc: doc,
        attachment: null,
        kind: kind,
        workType: finished ? 'finished' : 'job',
        name: name,
        jobid: frameData.jobid || frameData._jobid || frame.getAttribute('jobid') || frame.getAttribute('_jobid') || frame.src || '',
        hasTaskMarker: !!(wrap && wrap.querySelector('.ans-job-icon, .ans-task-icon, .task-condition, [aria-label*="任务点"], [aria-label*="未完成"]')),
        visible: true
      };
    },

    _buildFrameFallbackJob: function (frame) {
      if (!frame) return null;
      var className = String(frame.className || '');
      var src = String(frame.getAttribute('src') || frame.src || '');
      var data = String(frame.getAttribute('data') || '');
      var wrap = frame.parentElement;

      var kind = '';
      if (/ans-insertvideo-online|insertvideo/i.test(className) || /modules\/video|modules\/audio|video|audio/i.test(src)) {
        kind = 'video';
      } else if (/insertdoc/i.test(className) || /pagenum|objectid|\.ppt|\.pptx|\.pdf|\.doc|\.docx/i.test(data + ' ' + src)) {
        kind = 'read';
      }
      if (!kind) return null;

      var frameWin = null;
      var frameDoc = null;
      try {
        frameWin = frame.contentWindow || null;
        frameDoc = frameWin && frameWin.document ? frameWin.document : null;
      } catch (e0) {}
      var frameData = this._getChaoxingFrameData(frame, frameWin);
      // 批次 20-I：`.catalog_points_yi` 已从"已完成"判据里去掉 —— 它只长在目录项上、
      // 文案是「N个待完成任务点」（任务盒里现场量到 0 个），当完成证据是反的。
      var finished = !!(wrap && wrap.querySelector('.job-color, .ans-job-finished'));
      return {
        frame: frame,
        win: frameWin,
        doc: frameDoc,
        attachment: null,
        kind: kind,
        workType: finished ? 'finished' : 'job',
        name: frameData.name || frame.getAttribute('title') || this._getCurrentTitle() || '未知任务点',
        jobid: frameData.jobid || frameData._jobid || frame.getAttribute('jobid') || frame.getAttribute('_jobid') || src,
        hasTaskMarker: !!(wrap && wrap.querySelector('.ans-job-icon, .ans-task-icon, .task-condition, [aria-label*="任务点"], [aria-label*="未完成"]')),
        visible: true
      };
    },

    /**
     * 「这一帧为什么认不出类型」的紧凑签名 —— **批次 9-D 只取证，不改判据**。
     *
     * 为什么值得记：`javascript:` / `javascript:void(function(){document.open` 那一族帧
     * 在真实日志里每秒都被拒成同一句「认不出任务类型」，而它是「第一个做了、
     * 第二个又不做了」唯一可疑的现场。旧签名只有 src + 原因，**判不了那是空帧还是第二份卷子**，
     * 而凭这个去放宽类型判定，会连带把别的帧一起误收（正是用户警告过的"修一半、别的报废"）。
     *
     * 只在帧被拒时调用；整条 reject 日志本身有 30 秒 + 组合变化节流，允许多跑几次查询。
     * 每项都包异常 —— 跨域帧与 `document.open()` 写到一半的帧都可能直接抛。
     */
    // ⚠️ **这个对象要落进运行日志，所以里面只许出现字符串和数字。**
    // 真源：`runtime-log-store.js` 的 `cleanLogMeta` 从**第 4 层**起一律写成 `'[truncated]'`
    //   meta(0) → rejects(1) → 单条帧(2) → sig(3) → **sig 里的数组或对象 = 第 4 层** → 没了。
    // 批次 9 第一版把 `qHit` 写成「选择器 → 命中数」的**对象**，于是用户 2026-11-11 导出的
    // 真实日志里那条取证长这样：`"sig":{"answer":0,"frames":1,"qHit":"[truncated]","text":""}`
    // —— 取证字段自己不可读，等于白取证。**字符串只受 2000 字截断，数字原样保留**，
    // 所以前 5 个选择器的命中数按**位置**压成 `"1/0/0/3/0"`（`qHits`，用来定位是哪个类名命中的），
    // 总和 `qTotal` 则按**整份**清单的并集数（用来判"有没有题形"，见下面那段警告）。
    /**
     * 这一帧是不是**讨论模块**（`insertbbs` / `bbscircle`）—— 只用来把拒绝原因说准，
     * 不参与任何准入判定（批次 20-D）。
     *
     * 判据取三处，因为实测两种形状都出现过：模块自己就带 `module` 属性，
     * 或者属性在外层容器上、帧只留下 `/ananas/modules/insertbbs/index.html` 这个 src。
     * （讨论任务点的**真判据**只有一份，在讨论域的 `_findDiscussionModuleFrames`；
     * 这里只是给它配一句人能看懂的拒绝原因，不许在这里长出第二套讨论识别。）
     */
    _isDiscussionModuleFrame: function (frame) {
      if (!frame) return false;
      var mod = '';
      var src = '';
      try { mod = String(frame.getAttribute && frame.getAttribute('module') || ''); } catch (e0) {}
      try { src = String(frame.getAttribute && frame.getAttribute('src') || ''); } catch (e1) {}
      if (!mod) {
        // 属性挂在上层容器上时，往上最多找两层
        var box = frame.parentElement;
        for (var up = 0; up < 2 && box; up++) {
          try {
            mod = String(box.getAttribute && box.getAttribute('module') || '');
          } catch (e2) { mod = ''; }
          if (mod) break;
          box = box.parentElement;
        }
      }
      return /insertbbs|bbscircle|bbs|discuss/i.test(mod + ' ' + src);
    },


    /**
     * 这一帧是不是**投票封面**（`ananas/modules/zt/vote`）。
     *
     * 为什么单独问、不并进 `_kindFromAttachment`：附件那份映射已经认得出 insertvote，
     * 但 OCS 扫描的准入闸（`_searchChaoxingJobOcs`）在**匹配 jobid 之前**只看 DOM ——
     * 投票封面帧里既没有播放器也没有题形容器，那条闸当场把它拒了，附件根本没机会说话
     * （2026-11-11 真页实测：`rejects:[… "帧里认不出任务类型" src=/ananas/modules/zt/vote/…]`，
     * 而整节的未完成任务点就是它，于是 study finished → next unit → 「还有任务点未完成」死循环）。
     *
     * 判据只要一样就够：模块地址（帧自己说的），或封面那枚投票图标
     * `.ans-cmp-iconVote`（ananas 组件类名，别的模块没有）。
     */
    _isVoteCoverFrame: function (frame, doc) {
      var src = '';
      try { src = String(frame && (frame.getAttribute && frame.getAttribute('src') || frame.src) || ''); } catch (e0) { src = ''; }
      if (/ananas\/modules\/zt\/vote|\/zt\/vote\//.test(src)) return true;
      if (!doc || !doc.querySelector) return false;
      try { return !!doc.querySelector('.ans-cmp-iconVote'); } catch (e1) { return false; }
    },


    _frameRejectSignature: function (doc, found) {
      if (!doc) return { reach: 'no-doc' };
      var sig = {};
      var count = function (sel) {
        try { return doc.querySelectorAll(sel).length; } catch (e) { return -1; }
      };
      var fullText = '';
      try {
        fullText = String((doc.body && doc.body.innerText) || '').replace(/\s+/g, ' ').trim();
      } catch (eText) { fullText = ''; }
      // `text` 与 `textLen` 必须**两个都给**：只给片段时，「文本本来就空」和
      // 「片段被切没了」在日志里长得一模一样（`textLen` 才是判据，`text` 只是给人看的引子）。
      sig.textLen = fullText.length;
      sig.text = fullText.slice(0, 40);
      // 题形命中数**按真源清单逐个报**（批次 9-D）：这里手抄 `.TiMu` / `.questionLi`
      // 就等于给诊断开第二份选择器，改版时它比排查更容易骗人。
      // 前 5 条单独给位置串，是为了「哪个类名命中的」一眼能定位；
      // 它**不是**总数 —— 总数见下面 `qTotal`。
      var hits = [];
      try {
        (this._questionSelectors || []).slice(0, 5).forEach(function (sel) {
          hits.push(count(sel));
        });
      } catch (eSel) {}
      sig.qHits = hits.join('/');
      // ⚠️ `qTotal` 必须按**整份** `_questionSelectors` 的并集数，不能只数前 5 条。
      //   这条清单是**有序备选**，`_collectQuestionContainers`（抠题真源）是逐条试到底的，
      //   而真实日志里唯一命中的那条排在第 15：
      //     00:46:04 `quiz scan found 0 questions {docs:8,inputs:9,matchedSelectors:{"div[class*=\"question\"]":1}}`
      //   只数前 5 条 → `qTotal` 恒为 0 → 批次 10-C 的延时窗口**永远不会武装**，
      //   判据修对了、喂它的数取错了，等于没修（e2e 场景 45 的夹具就是照这个改的）。
      //   一次并集查询，不是 18 次：这一族帧每秒都可能重扫，取证也要算成本。
      sig.qTotal = 0;
      try {
        var allSelectors = this._questionSelectors || [];
        if (allSelectors.length) sig.qTotal = Math.max(0, count(allSelectors.join(',')));
      } catch (eUnion) {}
      sig.video = count('video');
      // 作答控件读**真源** `_quizAnswerControlSelector`（`li[qid]` / `#answer…` / `[role=radio|checkbox]`），
      // 不是只数 `[id^="answer"]`：新版前端有的卷子只有 `qid` 或 role，光看 id 会把真卷子读成"没有作答框"，
      // 于是 10-C 的延时窗口武装不上。准入闸问的就是这一串，取证必须和它同一个口径。
      sig.answer = count(this._quizAnswerControlSelector);
      sig.frames = count('iframe');
      try { sig.pan = doc.getElementById && doc.getElementById('panView') ? 1 : 0; } catch (ePan) { sig.pan = -1; }
      if (found) {
        try {
          sig.signals = Object.keys(found).filter(function (k) { return !!found[k]; }).join(',');
        } catch (eSig) {}
      }
      return sig;
    },

    /**
     * 「这一帧**有作答框、也命中了题形容器**，却一题都没抠出来」—— 批次 10-C。
     *
     * 为什么这一族不能当成「整节已完成」：真实日志 00:46:04
     *   `quiz scan found 0 questions {docs:8, inputs:9, matchedSelectors:{"div[class*=\"question\"]":1}}`
     *   → 1 秒后 `skip completed {by:"all-tasks-finished"}` → 点「下一节」；
     * 而 00:46:16 重新加载之后，**同一份卷子当场答成 3 题**。也就是说那一帧里坐着的就是一份
     * 还没渲染完的真卷子（有题形容器、有作答控件），只是抠题暂时为空 —— 平台把内容
     * `document.write` 进子帧需要时间，我们扫得太早，就把"还没长出来"读成了"已经做完"。
     * 这正是用户报的「第一个做了、第二个又不做了」和「判定为已完成了」。
     *
     * ⚠️ **代价必须封顶**：用户的另一条抱怨是「在已经完成的界面磨蹭很久」。所以这里不是
     * 「一直等」，而是**每个作用域（章节+卡片）只给一个窗口**，用完就照旧推进 ——
     * 与「判不准时停在原地、代价可见、会自愈」那条规矩一致，但不许把磨蹭换成另一种磨蹭。
     */
    _maybeHoldSkipForUnparsedQuiz: function (sig, src) {
      if (!sig) return false;
      if (!(Number(sig.qTotal) >= 1) || !(Number(sig.answer) >= 1)) return false;
      var now = Date.now();
      if (this._quizParseRetryUntil > now) return true;               // 同一窗口内不续期，否则永不超时
      var scope = '';
      try { scope = String(this._studyProgressKey() || (location.href + '|' + (this._getCurrentTitle() || ''))); } catch (eScope) {}
      if (scope && scope === this._quizParseRetryScope) {
        // 本张卡片已经用过窗口，且**这一轮没再给出新证据**：不再续期，让它推进。
        this._noteQuizParseRetryExhausted(now, sig, src);
        return false;
      }
      this._quizParseRetryScope = scope;
      this._quizParseRetryUntil = now + Math.min(12000, scaledMs(8000));
      emitRuntimeLog('warn', 'quiz frame has answer controls but no parsable questions, delay skip', {
        src: String(src || '').slice(0, 40),
        qHits: String(sig.qHits || ''), qTotal: sig.qTotal, answer: sig.answer,
        // 批次 11-A：`src:"quiz-scan"` 这一路给的是**页面级**数字，没有单帧文本可报，
        // 于是 `containers`（收着的题容器数）就是"命中了却被过滤掉 / 压根没容器"的分界。
        textLen: Number(sig.textLen) || 0, containers: Number(sig.containers) || 0,
        drop: String(sig.drop || ''),
        hint: '题形容器命中≥1 且作答框≥1、却一题都没抠出来 —— 多半是平台还没把卷子渲染进这一帧。' +
          '本卡片只给一个延时窗口，过期后照旧推进（不再空等）',
        holdMs: this._quizParseRetryUntil - now
      });
      return true;
    },

    /**
     * 「目录那一项还写着有任务点没做完」时，把 `all-tasks-finished` 那一句**有界按住** —— 批次 38。
     *
     * 为什么这一支单独要一份否决：走到 `all-tasks-finished` 的前提是
     * 「页面上**认得出**的任务框全都已完成」，这是一份 **absence 证据** —— 它说的是
     * "这一瞬间我没看见没做完的框"，不是"这一节没有没做完的任务点"。而学习通的任务框是
     * **惰性挂载**的（附件清单里有、DOM 里还没长出来），于是
     * 「刚交完第一份卷子、第二份还没挂载」和「整节真做完了」在这一支里**长得一模一样**。
     *
     * 现场账（2026-11-13，`.workbuddy/hold-no-skip.js` 把"本来要跳过"按住量到的三条）：
     * `skip completed {by:"all-tasks-finished", tasks:1, unfinished:0}` 连出三次，
     * 而**同一秒**目录项上分别写着「还有 1 / 2 / （数字读成 NaN）个待完成任务点」——
     * `unfinished` 读的是隐藏 `input.jobUnfinishCount`，那一族卡片上压根没有它。
     *
     * ⚠️ 所以这里认的是**「未做完」那颗标记本身**（`[class*="catalog_points"]`，现场文案
     *    「N个待完成任务点」），隐藏 input 只当加码证据 —— 与 `_hasTaskPoint()` 末段、
     *    `catalog-marker` 那一支**同一口径**，不许反过来读（批次 20-I 的教训：同一个 class
     *    在同一个文件里被两处读出相反含义，改一处就拆另一处）。
     *
     * 成本被两件事夹住，不许把"跳过"换成"磨蹭"（与 `_maybeHoldSkipForUnparsedQuiz` 同一套纪律）：
     *   ① **一张卡片只给一个窗口**：`_studyProgressKey()` 变了才算新证据、才重新起算；
     *      窗口内不续期，否则页面每几秒抖一下就是永不超时；
     *   ② **到期放行 + 留一条 warn**：AGENTS §2.7 —— 跳过用户的任务点必须可解释、可恢复。
     */
    _maybeHoldSkipForCatalog: function () {
      var item = null;
      try { item = this._catalogItemForChapter(); } catch (eItem) { item = null; }
      if (!item) return false;                       // 目录项都认不出来 = 没有这份证据，不否决
      var claimed = this._catalogUnfinishedCount(item);
      var marker = false;
      try { marker = !!item.querySelector('[class*="catalog_points"]'); } catch (eM) { marker = false; }
      if (!marker && !(claimed > 0)) return false;   // 目录没说"还有几个没做"

      var now = Date.now();
      if (this._catalogVetoUntil > now) return true;
      var scope = '';
      try {
        scope = String(this._studyProgressKey() || this._lastChapterKey || '') || 'no-scope';
      } catch (eScope) { scope = 'no-scope'; }
      if (scope === this._catalogVetoScope) {
        this._noteCatalogVetoSpent(now, claimed, marker);
        return false;
      }
      this._catalogVetoScope = scope;
      // 基础 15 秒：这里等的是**整帧挂载**（比同一帧渲染完慢），但又短到不至于让慢一节的
      // 代价扩散；`scaledMs` 让慢机放大，硬上限 20 秒保证最坏成本有界。
      this._catalogVetoUntil = now + Math.min(20000, scaledMs(15000));
      emitRuntimeLog('warn', 'catalog still lists unfinished task points, delay skip', {
        claimed: claimed, marker: marker, holdMs: this._catalogVetoUntil - now,
        hint: '页面上认得出的任务框都已完成，但目录那一项还写着「N个待完成任务点」—— ' +
          '多半是这一节还有任务框没挂载。先按住不翻页，窗口用掉照旧推进'
      });
      return true;
    },

    _noteCatalogVetoSpent: function (now, claimed, marker) {
      if (this._catalogVetoWarnAt && now - this._catalogVetoWarnAt < 60000) return;
      this._catalogVetoWarnAt = now;
      emitRuntimeLog('warn', 'catalog veto window spent, allow skip', {
        claimed: claimed, marker: !!marker,
        hint: '这一张卡片的延时窗口已经用掉：目录仍说有待完成，但页面没再长出新的任务框 —— ' +
          '放行完成判定。上一条 `delay skip` 与这条相隔多久，就是这一族任务框挂载实际需要的时间'
      });
    },

    _noteQuizParseRetryExhausted: function (now, sig, src) {
      if (this._quizParseRetryWarnAt && now - this._quizParseRetryWarnAt < 60000) return;
      this._quizParseRetryWarnAt = now;
      emitRuntimeLog('warn', 'quiz parse retry spent, allow skip', {
        src: String(src || '').slice(0, 40),
        qTotal: sig.qTotal, answer: sig.answer,
        containers: Number(sig.containers) || 0,
        hint: '延时窗口已经用掉：这一帧仍然抠不出题，放行完成判定 —— 下一份日志里这条与上一条' +
          ' `delay skip` 相隔多久，就是这一族卷子渲染实际需要的时间'
      });
    },

    /**
     * 页面级「有作答框 + 命中题形、却一题没抠出来」信号 —— 批次 11-A。
     *
     * ⚠️ 这一条补的是 10-C 接错的那根线。10-C 的窗口只挂在**「帧被拒」**那条路上，
     * 而真实日志 01:49:17 那一帧的签名是 `answer:0`、`text:""`（卷子压根还没被
     * `document.write` 进那一帧），闸门条件 `qTotal>=1 && answer>=1` 当场不成立 ——
     * 于是"修好了"的延时窗口在真实页面**一次都没武装过**，用户看到的还是同一句
     * `skip completed {by:"all-tasks-finished"}`。
     * 同一时刻真正量到正确形状的，是 `_handleQuiz` 那句 0 题诊断（00:46:04：
     * `inputs:9` + `matchedSelectors:{"div[class*=\"question\"]":1}` + 容器 0 个），
     * 但它说完就扔，没有任何判据读它。这里把**同一份数字**接进**同一个有界窗口**。
     *
     * 一次诊断要遍历 ≤8 个文档 × 18 条选择器，所以只在「这张卡片还可能拿到窗口」时才算：
     * 窗口已经武装（`_isCurrentCompleted` 正在拦）或本卡片预算已用掉 → 直接 null。
     * 落盘字段全部标量（批次 10-A 的规矩）。批次 12：`dropStages` 真实形状是
     * 「选择器 → {matched,filtered,deduped,unparsable}」，旧写法按数字读它 → `:NaN`，
     * 现在统一走 `_flattenDropStages`；`qTotal` 改成**逐文档取最大值再相加**，
     * 因为真页面同一批 24 道题被三族选择器各数一遍，相加给出页面里根本没有的 73。
     */
    _quizScanRetrySignal: function (preferredDoc) {
      var now = Date.now();
      if (this._quizParseRetryUntil > now) return null;
      var scope = '';
      try {
        scope = String(this._studyProgressKey() || (location.href + '|' + (this._getCurrentTitle() || '')));
      } catch (eScope) {}
      if (scope && scope === this._quizParseRetryScope) return null;

      var diag = null;
      try { diag = this._diagnoseQuestionScan(preferredDoc || null); } catch (eDiag) { return null; }
      if (!diag || !Array.isArray(diag.docs)) return null;

      var answer = 0;
      var qTotal = 0;
      diag.docs.forEach(function (d) {
        if (!d) return;
        answer += Number(d.inputs) || 0;
        var hitMap = d.selectors || {};
        // ⚠️ 批次 12：这里取**每条选择器命中的最大值**，不是全部相加。
        // 真页面实测：同一批 24 道题被 `.TiMu` / `.singleQuesId` / `div[class*="TiMu"]`
        // 各数了一遍，相加给出 `qTotal:73` —— 一个页面里根本没有的数字。
        // 三条选择器的各自数量本来就在 `matchedSelectors` 里，这里只要"大概有几道题"，
        // 而判据是 `>=1`：取最大值一样能开门（真页面那条 `div[class*="question"]:1` 仍然算 1）。
        var docMax = 0;
        Object.keys(hitMap).forEach(function (k) {
          var n = Number(hitMap[k]) || 0;
          if (n > docMax) docMax = n;
        });
        qTotal += docMax;
      });
      if (!(qTotal >= 1) || !(answer >= 1)) return null;

      return {
        qTotal: qTotal, qHits: '', answer: answer,
        containers: Number(diag.containers) || 0,
        docs: diag.docs.length, drop: this._flattenDropStages(diag.dropStages),
        textLen: 0, text: ''
      };
    },

    /**
     * 「凭什么说这一节做完了」—— 批次 11-B，**只取证、不改判据**。
     *
     * 用户四轮反馈里最要命的一句是「怎么说已完成了？」，而 `skip completed` 整条日志只有
     * `{title, by}` 两个字段：既看不出那一刻任务点清单长什么样，也看不出页面上还剩几个
     * 作答框、延时窗口是用掉了还是根本没武装。下一份导出必须能自己回答这个问题。
     *
     * 全部走只读判据：`_isQuizLearningPending` 会重置答题状态（有副作用），**不许**调。
     */
    _skipCompletedEvidence: function () {
      var ev = {
        by: this._completionEvidence || 'unknown',
        tasks: 0, unfinished: 0, taskTypes: '', unfinishedTypes: '',
        inputs: 0, qTotal: 0, containers: 0, drop: '',
        retryLeftMs: 0, retrySpent: false
      };
      try {
        var tasks = this._collectVisibleTaskFrames();
        ev.tasks = tasks.length;
        // `_classifyTaskFrame` 给的是 `type`（work/video/read/…），不是 `kind` ——
        // 「看见了哪几个任务点、各自完成没有」必须按这一族名字落盘，否则又是一句自证的空话。
        var allTypes = {};
        var openTypes = {};
        tasks.forEach(function (t) {
          var k = String((t && t.type) || 'other');
          allTypes[k] = (allTypes[k] || 0) + 1;
          if (!t || !t.finished) openTypes[k] = (openTypes[k] || 0) + 1;
        });
        var joinTypes = function (map) {
          return Object.keys(map).map(function (k) { return k + ':' + map[k]; }).join('/');
        };
        ev.unfinished = tasks.filter(function (t) { return !t || !t.finished; }).length;
        ev.taskTypes = joinTypes(allTypes).slice(0, 90);
        ev.unfinishedTypes = joinTypes(openTypes).slice(0, 90);
      } catch (eTasks) {}
      try {
        var diag = this._diagnoseQuestionScan(null);
        if (diag && Array.isArray(diag.docs)) {
          ev.inputs = diag.docs.reduce(function (sum, d) { return sum + (Number(d && d.inputs) || 0); }, 0);
          // 与 `_quizScanRetrySignal` 同一个口径（批次 12）：每份文档取最大命中数再相加，
          // 求和会把同一批题按族名数三遍（真页面 24 题报成 73）。
          ev.qTotal = diag.docs.reduce(function (sum, d) {
            var hitMap = (d && d.selectors) || {};
            var docMax = 0;
            Object.keys(hitMap).forEach(function (k) {
              var n = Number(hitMap[k]) || 0;
              if (n > docMax) docMax = n;
            });
            return sum + docMax;
          }, 0);
          ev.containers = Number(diag.containers) || 0;
          ev.drop = this._flattenDropStages(diag.dropStages);
        }
      } catch (eDiag) {}
      try {
        ev.retryLeftMs = Math.max(0, (Number(this._quizParseRetryUntil) || 0) - Date.now());
        var scope = String(this._studyProgressKey() || (location.href + '|' + (this._getCurrentTitle() || '')));
        ev.retrySpent = !!(scope && scope === this._quizParseRetryScope);
      } catch (eRetry) {}
      // ⚠️ 只落**标量**（批次 10-A 那条：日志里塞对象，`Number(对象)` = NaN、深度也被存储裁掉）。
      // 目录这一族是 `by:"catalog-marker"` 的全部依据，没有它们这句话就还是答不上「凭什么说做完了」。
      try {
        var cat = this._catalogItemForChapter();
        ev.catalogId = cat ? String(cat.id || '').slice(0, 24) : '';
        ev.catalogMark = cat ? (function (node) {
          var kids = node.children || [];
          for (var ci = 0; ci < kids.length; ci++) {
            var kc = String(kids[ci].className || '');
            if (/catalog_points|icon_Completed|icon_completed/.test(kc)) return kc.replace(/\s+/g, ' ').trim().slice(0, 34);
          }
          return '';
        })(cat) : '';
        ev.catalogUnfinished = String(this._catalogUnfinishedCount(cat));
        ev.chapterAgeMs = this._chapterChangedAt ? Date.now() - this._chapterChangedAt : -1;
        ev.frameLoadingLeftMs = Math.max(0, (Number(this._taskFrameLoadingUntil) || 0) - Date.now());
      } catch (eCat) {}
      return ev;
    },


    _searchIFramesOcs: function (rootDoc) {
      var list = [];
      try {
        list = Array.from(rootDoc.querySelectorAll('iframe'));
      } catch (e) {
        return [];
      }
      var result = [];
      while (list.length) {
        var frame = list.shift();
        try {
          if (frame && frame.contentWindow && frame.contentWindow.document) {
            result.push(frame);
            var frames = frame.contentWindow.document.querySelectorAll('iframe');
            list = list.concat(Array.from(frames || []));
          }
        } catch (e2) {}
      }
      return result;
    },

    _searchChaoxingJobOcs: function (searchedJobs) {
      var knowCardWin = this._getMainWindow();
      if (!knowCardWin) return null;
      // 跨域窗口读 .document 会抛 SecurityError：验证码/反作弊页常把主 iframe 指向跨域地址，
      // 裸访问会每轮打断 tick（验证码永远轮不到处理）—— 必须走 _safeWinDoc
      var knowCardDoc = this._safeWinDoc(knowCardWin);
      if (!knowCardDoc) {
        this._markMainFrameCrossOrigin();
        // ⚠️ 批次 35：这一刻 `searchedCount` 必然是 0（连一个帧都枚举不出来），
        //   而现场日志原先只有「清单认到了 10 个任务点、一个帧都没配上」这一格事实 ——
        //   真正的原因（主帧读不到、它指向哪一站）没人说。判据与 `_checkBlockedByCrossOrigin`
        //   共用同两个 helper，所以这句和那句不可能互相打脸。
        //   节流 15 秒：本方法被 OCS 循环每秒调一次。
        var nowUnreadable = Date.now();
        if (nowUnreadable - (this._frameUnreadableLogAt || 0) > 15000) {
          this._frameUnreadableLogAt = nowUnreadable;
          var unreadOrigin = this._frameOriginOf(this._getMainFrame());
          emitRuntimeLog('warn', 'study search skipped: main frame document unreadable', {
            srcOrigin: unreadOrigin || '(no-src)',
            topOrigin: String(location.origin || ''),
            sameSite: this._isFrameSameSiteAsTop(unreadOrigin),
            attachments: (this._getChaoxingAttachments() || []).length
          });
        }
        return null;
      }
      this._mainFrameCrossOriginSince = 0;
      var appRef = this;
      var attachments = this._getChaoxingAttachments();
      var searchJobElement = function (frame) {
        var doc = appRef._safeDocOf(frame);
        if (!doc) return null;
        return {
          videojs: doc.querySelector('#video,#audio'),
          // 与 `_detectChaoxingJobElements` 同一个判据：问「抠不抠得出题」，
          // 不再问「像不像题」（`.question-content` 一类通用类名在课件帧里也有）。
          quiz: appRef._documentHasQuiz(doc),
          // 准入闸专用的弱信号，见 `_detectChaoxingJobElements` 里同名字段的注释。
          // 判类型**不许**读它 —— 那正是「像题即题」把课件判成测验的那条路。
          quizLike: !!doc.querySelector(appRef._quizDetectorSelector),
          // 投票封面帧：这里能拿到 frame 自己，所以模块地址也算信号。
          // 判"这是不是投票"只此一处真源（`_isVoteCoverFrame`），两条扫描链共用。
          vote: appRef._isVoteCoverFrame(frame, doc),
          read: doc.querySelector('#img.imglook'),
          // 专题阅读 readV2：预览帧只有 `.readInfo`（里面那句「点击去阅读」），
          // 没有 #img.imglook / panView；漏了这一格整节会被判成「没有任务帧」。
          readV2: doc.querySelector('.readInfo'),
          pptWithAudio: doc.querySelector('.swiper-container'),
          hyperlink: doc.querySelector('#hyperlink'),
          timereader: doc.querySelector('iframe[name="bookifame"][src*="timing"]'),
          // 纯 PDF / WPS 文档帧：既没有 #img.imglook（那不是图片型阅读），
          // 也没有 swiper（那不是带音频的 PPT），只有 #panView / .pageNum。
          //
          // 以前这里没有这一项，于是这类帧在下面那行 `!(found.xxx || ...)` 里
          // 直接 `continue` —— **永远不进入 OCS 调度**。
          // 「有些微课 PDF/WPS 文档卡住没有任何动作」正是由此而来。
          // 注意这一项必须放在 || 链的**最后**：它是兜底，不能抢走上面更明确的类型。
          pagedDoc: (doc.getElementById && doc.getElementById('panView')) || doc.querySelector('.pageNum')
        };
      };

      var iframes = this._searchIFramesOcs(knowCardDoc);
      // 每个被跳过的帧**为什么**被跳过 —— 一个都没匹配上时打出来。
      //
      // 为什么值得记：这个函数的失败**没有任何报错**，只是返回 null，
      // 然后整章被 `nextUnit()` 推过去。现场日志里只有一句
      // `search finished on page {"searchedCount":0}` —— 知道"没匹配上"，
      // 但**不知道卡在哪一条**（帧认不出？取不到 jobid？jobid 不在附件清单里？），
      // 只能靠人猜。用户报过的「两个大题目只做第一个」当初就是这么查的。
      //
      // 只记前 8 条，避免日志洪水。
      var rejects = [];
      var noteReject = function (frame, reason, sig) {
        if (rejects.length >= 8) return;
        var src = '';
        try { src = String(frame && frame.getAttribute && frame.getAttribute('src') || '').slice(0, 40); } catch (eSrc) {}
        var item = { src: src, reason: reason };
        // ⚠️ 「认不出类型」这一族必须带**帧里到底有什么**（批次 9-D，只取证不改判据）。
        // 真实日志 00:46:55 的 `frames:8` 里有 4 个 `javascript:void(function(){document.open`
        // 和 3 个 `javascript:` 帧全落在这一条 —— 这正是用户报的「第一个做了、第二个又不做了」
        // 唯一的可疑现场，但旧日志只报 src 前 40 字，**判不了那是空帧还是第二份卷子**。
        // 没有证据就动类型判定，代价是别的帧跟着一起被误收（用户明确警告过的"修一半报废一堆"）。
        if (sig) {
          item.sig = sig;
          // 批次 10-C：**这一条不改准入判据**（那是 9-D 刻意留着的），只在
          // 「有作答框 + 命中题形容器 + 一题没抠出」时给完成判定加一个有界延时。
          if (appRef._maybeHoldSkipForUnparsedQuiz(sig, src)) item.delay = 'quiz-parse';
          // 批次 19-B：帧**自己说还没加载好**（「正在为您加载文件…」或整张白纸）时，
          // 给发现窗口加一个有界延时。同样不改准入判据，只把"这一节做完了"往后推。
          //
          // ⚠️ 批次 253 现场：空白帧还必须像**任务帧**才配等。实测一个视频页里躺着
          // `#mindmap` / `#reportFrame` / `#popFrameId` / `#hidePopFrameId` / `voteIframe`
          // 五枚空白辅助 iframe（src 空、可读、无内容），而附件清单里还有那条任务点 ——
          // `hasInventory` 为真，于是每节白等 15 秒。真任务帧的 class/jobid 是认得出来的
          // （现场 `ans-attach-online ans-insertvideo-online` + `jobid=…`），空白辅助帧没有。
          var taskish = false;
          try {
            var fcls = String(frame && frame.className || '');
            var fid = String(frame && frame.id || '');
            var fname = String(frame && frame.getAttribute && frame.getAttribute('name') || '');
            var fjob = String(frame && frame.getAttribute &&
              (frame.getAttribute('jobid') || frame.getAttribute('data')) || '');
            taskish = !!(fjob || /ans-attach|attach-online|insertvideo|insertdoc|insertbbs|ans-job|jobid/i
              .test(fcls + ' ' + fid + ' ' + fname));
          } catch (eTaskish) { taskish = false; }
          if (appRef._noteTaskFrameStillLoading(sig, src, (attachments || []).length > 0, taskish)) item.loading = 'frame-loading';
        }
        rejects.push(item);
      };
      // 批次 510／队列 #321：目录那一份证据**每轮只读一次**（下面那个帧循环每秒被调一次，
      // ⛔ 把读目录挂到主干上），而且只在「帧里说这一条不用做了」那一支才去问。
      // 三格分开：`claimed` 是数字（目录说了几个）/ `NaN`（有目录项却读不出）/ `null`（压根没有这一项）。
      var catalogOnce = null;
      var readCatalogEvidence = function () {
        if (catalogOnce) return catalogOnce;
        var claimed = NaN;
        try {
          var it = appRef._catalogItemForChapter();
          claimed = it ? appRef._catalogUnfinishedCount(it) : null;
        } catch (eEv) { claimed = NaN; }
        catalogOnce = { claimed: claimed };
        return catalogOnce;
      };
      // 两侧对照的格数（§2 第 12 条：四格各占一格，⛔ 压成"有冲突／没冲突"两态）
      var stateCells = { agree: 0, conflict: 0, 'one-sided': 0, unreadable: 0 };
      for (var i = 0; i < iframes.length; i++) {
        var frame = iframes[i];
        try {
          var win = frame.contentWindow;
          var doc = appRef._safeWinDoc(win);
          var found = searchJobElement(frame);
          // 类型仲裁只有一份顺序 —— `_kindFromChaoxingElements`。
          // 这一关先只问 DOM（附件要到下面匹配 jobid 时才拿到），因为
          // 「帧里什么信号都没有」必须在匹配 jobid 之前就被拒掉并留下原因。
          var domKind = this._kindFromChaoxingElements(found, null, doc);
          // ⚠️ 准入闸问的是「这帧有没有**任何**任务信号」，不是「这帧是什么任务」——
          //   后者只许由 `_kindFromChaoxingElements` 一处回答。两个问题合并成一个
          //  （只用 `!domKind` 当闸）会把「认不出作答控件的真卷子」整帧拒掉：
          //   三层嵌套里 `.TiMu` 只挂在内层、且那份卷子的选项没有 `qid` 时，
          //   `domKind` 为空 → 连 jobid 匹配都不做 → 整章静默跳过。
          //   实测这样改把 3 条 2026-10-17 真实故障夹具全线改红（2026-11-10 批次 2）。
          //   弱信号 `quizLike` 只放它**进门**，类型仍然由「附件 + 窄判据」定，
          //   所以课件页该走阅读链路还是走阅读链路（见「任务类型仲裁」场景）。
          if (!win || !found || (!domKind && !found.quizLike)) {
            // ⚠️ 讨论任务点（`insertbbs` / `bbscircle`）**本来就不归这条链** —— 它由
            // 讨论域那条独立的 `_tryDiscussionTask` 处理。原先它和"真认不出类型"共用
            // 同一句原因，于是实测日志里的 `rejects:[work + 3× insertbbs]` 看起来像
            // "识别失败"，而实际是"这压根不是我该做的活"（批次 20-D：只分开原因，不放开准入）。
            var discReject = this._isDiscussionModuleFrame(frame)
              ? '讨论任务点（insertbbs/bbscircle）：由讨论链路处理，这条链不建 job'
              : '';
            noteReject(frame, discReject || '帧里认不出任务类型（视频/阅读/测验/PPT/超链接/翻页文档都没有）',
              this._frameRejectSignature(doc, found));
            continue;
          }
          // 纯文档帧还有一道闸：外层容器必须真的带任务点。
          // 否则它只是页面上的说明性/预览性文档，接管它会白白占住调度。
          if (domKind === 'document') {
            if (!appRef._frameHasTaskPoint(doc)) {
              noteReject(frame, '纯文档帧，但外层容器没有任务点标记');
              continue;
            }
          }
          var frameDataStr = (win.frameElement && win.frameElement.getAttribute('data')) || (((win.frameElement && win.frameElement.contentWindow) && win.frameElement.contentWindow.parent && win.frameElement.contentWindow.parent.frameElement && win.frameElement.contentWindow.parent.frameElement.getAttribute('data'))) || '{}';
          var frameData = this._safeJsonParse(frameDataStr, {});
          var targetJobId = frameData.jobid || frameData._jobid || this._findJobIdInAncestorFrames(win);
          if (!targetJobId) {
            // readV2 预览帧的 jobid 只写在 src 上（iframe 的 data 属性为空），
            // 附件清单里对得上的是 `read-219328426` 这一串；从 URL 里原样读回来。
            try {
              var srcJob = String(frame.getAttribute('src') || '');
              var mJob = srcJob.match(/[?&]jobid=([^&]+)/);
              if (mJob) targetJobId = decodeURIComponent(mJob[1]);
            } catch (eSrcJob) {}
          }
          if (!targetJobId) {
            // 签名在这一支同样要带：「第二份卷子在哪一层」的取证不区分它死在准入闸还是死在 jobid
            noteReject(frame, '取不到 jobid（本层 data 为空，往上找祖先帧也没有）',
              this._frameRejectSignature(doc, found));
            continue;
          }

          var attachment = attachments.find(function (attachmentItem) {
            var attachmentJobId = attachmentItem && (attachmentItem.jobid || (attachmentItem.property && attachmentItem.property._jobid));
            if (!attachmentJobId) return false;
            return String(attachmentJobId) === String(targetJobId);
          });
          if (!attachment) {
            noteReject(frame, 'jobid=' + String(targetJobId).slice(0, 20) + ' 在附件清单里找不到');
            continue;
          }
          if (searchedJobs && searchedJobs.find(function (job2) {
            return job2 && String(job2.mid || job2.jobid || '') === String((attachment.property && attachment.property.mid) || attachment.jobid || '');
          })) {
            noteReject(frame, '这个任务点本轮已经搜过');
            continue;
          }

          var jobName = this._getChaoxingJobName(attachment);
          var jobKind = this._kindFromChaoxingElements(found, attachment, doc);
          var workType = this._getAttachmentWorkType(attachment);
          if (this._isDocumentFrameFinished(doc) || (jobKind === 'quiz' && this._isQuizPassedOrFinished(doc))) {
            workType = 'finished';
          }
          // 同一份卷子我们**自己刚答过**，这一轮也不必再做。
          // 平台有时交完卷不马上渲染结果页（提交按钮还挂着），于是"页面看着没做完"，
          // 而 `_handleQuiz` 因为有 `_quizAnswered` 又直接返回 —— 两边一夹就是死循环
          //（实测 2026-10-17：同一份卷子被反复匹配 6 分钟，一次都没真做）。
          if (jobKind === 'quiz' && workType === 'job' && this._quizAnswered &&
              this._quizRunPaperKey && String(targetJobId) === String(this._quizRunPaperKey)) {
            workType = 'finished';
          }
          var func = null;
          // ⚠️ 路由**只按上面仲裁出来的 jobKind 分派**，不许再看 `found.xxx` 布尔位：
          //   仲裁与路由各留一份顺序的话，下一次改顺序必然只改到其中一份
          //   （原来这两份已经不一致：这里 `timereader` 排在 `ppt-audio` 前，
          //   `_buildSyntheticChaoxingJob` 那份却把 `documentJob` 排在两者之前）。
          if (jobKind === 'video') {
            if (!this.configs.enableMedia) {
              noteReject(frame, '是视频任务，但「媒体」开关是关的');
              continue;
            }
            if (workType === 'job' || (workType === 'finished' && this.configs.restudy)) {
              func = function (self, jobFrame, jobWin, jobDoc, name, att) {
                return function () {
                  return self._playChaoxingMediaJob({
                    frame: jobFrame,
                    win: jobWin,
                    doc: jobDoc,
                    attachment: att,
                    kind: 'video',
                    workType: workType,
                    name: name,
                    jobid: targetJobId
                  });
                };
              }(this, frame, win, doc, jobName, attachment);
            }
          } else if (jobKind === 'quiz') {
            if (this._isQuizApiUnavailable()) {
              // ⚠️ 这两条以前都是**静默** continue —— 现场日志里一个字都没有，
              // 用户只看到「本页没有可做的任务点」，然后整章被推过去，还反复空转。
              // 与 AGENTS §2.7「跳过用户的任务点必须留日志 + 可恢复」冲突，补上原因。
              // 只在 `workType === 'job'`（平台说这份卷子**还必做**）时记 13-B 的按住标记：
              // 已经做完的卷子不该因为没填 key 就把整节按住。
              if (workType === 'job') this._noteQuizBlockedByApi(this._getQuizApiUnavailableReason());
              noteReject(frame, '是测验任务，但答题链路当前不可用（' + (this._getQuizApiUnavailableReason() || '原因未知') + '）');
              continue;
            }
            if (!(workType === 'job' || (workType === 'finished' && this.configs.restudy))) {
              var convReason = '是测验任务，但被判定为「' + workType + '」——重学模式没开时不再重做';
              if (workType === 'finished') {
                var conv = appRef._convergeTaskState(workType, readCatalogEvidence().claimed, appRef.configs.restudy);
                stateCells[conv.cell] = (stateCells[conv.cell] || 0) + 1;
                if (conv.cell === 'conflict') {
                  // 现场那一形（用户旁证：8.4 节「看了 2 个帧、清单上 1 个任务点」）：
                  // 附件属性说这份卷子已通过，目录同一节还写着待完成 —— ⛔ 拿任何一侧当结论，
                  // 也⛔ 把这一条读成「这一节做完了」。跳过这一节另有 `_maybeHoldSkipForCatalog` 那一拍按住。
                  convReason += '（⚠️ 目录这一节还写着 ' + Number(readCatalogEvidence().claimed) +
                    ' 个待完成 —— 两处说法不一致，这一条不许读成「这一节做完了」）';
                }
              }
              noteReject(frame, convReason);
              continue;
            }
            func = function (self, jobDoc, jobKey) {
              return async function () {
                // ⚠️ 必须先切"在答哪一份卷子"：同一张学习卡片里有两份试卷时，
                //    第一份交完 `_quizAnswered` 会一直为 true，
                //    而 `_handleQuiz` 第一行就会因此直接 return —— 第二份永远不答。
                self._syncQuizPaperRunState(jobKey, jobDoc);
                await self._handleQuiz(jobDoc);
              };
            }(this, doc, targetJobId);
          } else if (jobKind === 'read' || jobKind === 'readv2' || jobKind === 'ppt-audio' || jobKind === 'timereader' || jobKind === 'document') {
            if (!this.configs.enablePPT) {
              noteReject(frame, '是阅读/文档任务，但「文档」开关是关的');
              continue;
            }
            if (workType === 'job' || (workType === 'finished' && this.configs.restudy)) {
              func = function (self, jobFrame, jobWin, jobDoc, name, att, jobKind) {
                return function () {
                  return self._runChaoxingReadJob({
                    frame: jobFrame,
                    win: jobWin,
                    doc: jobDoc,
                    attachment: att,
                    kind: jobKind,
                    workType: workType,
                    name: name,
                    jobid: targetJobId
                  });
                };
              }(this, frame, win, doc, jobName, attachment, jobKind);
            }
          } else if (jobKind === 'vote') {
            // ⚠️ 用 `=== false` 而不是 `!x`（与 enableDiscussion 那几道闸同一个写法）：
            //   升级前的 localStorage 里**没有** enableVote 这一项，`!undefined` 会把
            //   所有老用户的投票静默挡掉 —— 那正是本次要修的那个死循环。
            if (this.configs.enableVote === false) {
              noteReject(frame, '是投票任务，但「自动投票」开关是关的');
              continue;
            }
            if (workType === 'job' || (workType === 'finished' && this.configs.restudy)) {
              func = function (self, jobFrame, jobWin, jobDoc, name, att) {
                return function () {
                  return self._runChaoxingVoteJob({
                    frame: jobFrame,
                    win: jobWin,
                    doc: jobDoc,
                    attachment: att,
                    kind: 'vote',
                    workType: workType,
                    name: name,
                    jobid: targetJobId
                  });
                };
              }(this, frame, win, doc, jobName, attachment);
            }
          } else if (jobKind === 'hyperlink') {
            if (!this.configs.enableHyperlink) {
              noteReject(frame, '是超链接任务，但「超链接」开关是关的');
              continue;
            }
            if (workType === 'job' || (workType === 'finished' && this.configs.restudy)) {
              func = function (jobDoc) {
                return function () {
                  try {
                    var link = jobDoc.querySelector('#hyperlink, a[href]');
                    if (link) link.click();
                  } catch (e3) {}
                  return Promise.resolve();
                };
              }(doc);
            }
          }

          if (func) {
            // 已经在"放弃名单"里的任务点直接跳过：这类任务点多半被老师设成防拖拽/
            // 不可翻页，或者本身不计分。反复重试只会耗时间（尤其是反复回到同一章时）。
            // 名单 24 小时自动过期，控制台 xxtAI.clearTaskGiveUp() 也能立刻清掉。
            var giveUpTaskKey = this._taskPointKey({ jobid: targetJobId, attachment: attachment, name: jobName });
            // 现场（队列 #138，2026-12-09）：一次网络抖动就能把视频写进 24 小时名单，
            // 而**读侧从不回收** —— 视频后来好好的，这一拍还是被按停，表现成用户那句
            // 「一直暂停前面没有完成的视频，我点开始它还会在识别之后重新暂停」。
            // 所以进来先问一句「媒体是不是已经好了」，好了就把这一枚放出来再走正常链路。
            var giveUpHolds = this._isTaskGivenUp(giveUpTaskKey);
            if (giveUpHolds && this._releaseGivenUpIfRecovered(giveUpTaskKey, doc, { jobid: targetJobId, name: jobName, attachment: attachment }) === 'released') giveUpHolds = false;
            if (giveUpHolds) {
              if (!this._taskGiveUpLogged) this._taskGiveUpLogged = Object.create(null);
              var giveUpKey = String(targetJobId || jobName);
              if (!this._taskGiveUpLogged[giveUpKey]) {
                this._taskGiveUpLogged[giveUpKey] = true;
                emitRuntimeLog('info', 'skip task point in give-up list', {
                  name: String(jobName || '').slice(0, 40),
                  hint: '24 小时内不再尝试；xxtAI.clearTaskGiveUp() 可清除'
                });
              }
              // 老记录里没有 leaf（批次 255 之前写下的）——在这里补上，索引下一拍就能
              // 把整枚目录叶标成「没有可做的」，P2 不再反复点回同一枚已放弃的小节。
              try {
                var leafM = String((attachment && attachment.otherInfo) || '').match(/nodeId_(\d+)/i);
                if (leafM && leafM[1]) {
                  var giveMap = this._taskGiveUpMap();
                  var giveRec = giveMap[giveUpTaskKey];
                  if (giveRec && !giveRec.leaf) {
                    giveRec.leaf = 'cur' + leafM[1];
                    localStorage.setItem(this._taskGiveUpStoreKey, JSON.stringify(giveMap));
                  }
                }
              } catch (eBackfill) {}
              // 现场（2026-11-28）：放弃名单里的视频任务点，站点仍让它自己播/重播，
              // `_isActiveStudyJobPending` 每拍为真 —— runner 永远在等一支已经放弃的视频，
              // 目录又写着 1 个待完成，整节死锁（10 分钟没有前进）。
              // 放弃即按停并隔离这一枚播放器，让守护把节交出去。
              // 30 秒一次即可：搜索每秒都跑，站点重播时下个窗口会再按一次，
              // 但别把 `clear media pending` 每秒刷进日志环。
              var pauseKey = String(giveUpTaskKey || giveUpKey);
              var pauseNow = Date.now();
              var lastPause = (this._givenUpMediaPaused && this._givenUpMediaPaused[pauseKey]) || 0;
              if (!lastPause || pauseNow - lastPause > 30000) {
                try {
                  var gdoc = this._safeDocOf(frame);
                  var gmedia = (gdoc && gdoc.querySelector('video,audio')) || this._videoEl || null;
                  if (gmedia) {
                    try { gmedia.pause(); } catch (eGPause) {}
                    if (!this._mediaQuarantine) this._mediaQuarantine = new WeakMap();
                    this._mediaQuarantine.set(gmedia, {
                      job: { jobid: targetJobId, name: jobName, attachment: attachment },
                      quarantined: Date.now(),
                      at: Date.now(),
                      code: 0,
                      message: 'task-given-up',
                      currentTime: Number(gmedia.currentTime || 0),
                      duration: Number(gmedia.duration || 0)
                    });
                    this._clearMediaPendingState('task-given-up');
                  }
                } catch (eGMedia) {}
                if (!this._givenUpMediaPaused) this._givenUpMediaPaused = Object.create(null);
                this._givenUpMediaPaused[pauseKey] = pauseNow;
              }
              noteReject(frame, '这个任务点在"放弃名单"里（24 小时内不再尝试）');
              continue;
            }
            return {
              mid: (attachment.property && attachment.property.mid) || attachment.jobid || targetJobId,
              jobid: targetJobId,
              attachment: attachment,
              kind: jobKind,
              name: jobName,
              workType: workType,
              frame: frame,
              win: win,
              doc: doc,
              func: func
            };
          }

          // 走到这里：帧认得出类型、jobid 也对上了，但**这一轮轮不到它做** ——
          // workType 不是 job（已判完成 / 不是任务点），或对应的开关是关的。
          // 以前这里一句话都不说，于是「任务点被跳过」在日志里完全不可见（本次排查
          // 就卡在这上面：日志只有 frames:8 和 7 条「认不出类型」，看不出第 8 个帧去哪了）。
          noteReject(frame, '帧认出来了但本轮不需要执行（workType=' + workType + '）');
          continue;
        } catch (e4) {}
      }
      // 一个都没匹配上 —— 把每个帧**被哪一条挡下来**打出来。
      // 这条日志是"整章被跳过"这类问题唯一能自证的线索：没有它，
      // 现场只剩一句 `searchedCount: 0`，得靠人猜是哪一层出的问题。
      if (rejects.length) {
        // ⚠️ 必须节流：本方法被 OCS 循环**每秒**调一次，而"一个任务点都没匹配上"
        // 这个状态**可能持续好几分钟**（典型：整页的题都在一个认不出的帧里）。
        // 不节流的话日志缓冲会被这一条刷爆、把真正有用的条目全挤掉 ——
        // 实测用户导出的 200 条里，大半就是同一句的重复。
        // 判据：拒绝原因的组合变了（页面结构变了）或距上次已超过 30 秒，才再记一条。
        // ⚠️ 批次 92：**只认签名变了会被逐拍抖动绕过**（同族 37 / 51）—— 现场 24 分钟
        //   的环里这一条出现 4 次，取证显示两枚帧都还挂着 `frame-loading`，
        //   也就是"还没长出来"被说成了"挑不出活"。现在：签名变了也要距上一条 5 秒以上，
        //   30 秒那条地板不动（状态可能真的变了，得补一句）。
        var allStillLoading = this._rejectsAllStillLoading(rejects);
        var rejectSignature = rejects.map(function (item) {
          return String(item.reason || '');
        }).join('|') + (allStillLoading ? '|still-loading' : '');
        var nowReject = Date.now();
        if (this._jobRejectLogDue(rejectSignature, nowReject)) {
          this._jobRejectSignature = rejectSignature;
          this._jobRejectLogAt = nowReject;
          emitRuntimeLog('warn', 'search job: every candidate frame was rejected', {
            frames: iframes.length,
            attachments: attachments.length,
            // 「每一枚候选帧都自己写着还没加载好」单独占一格，不许和"帧里真没活"混成一句：
            // 前者界面该说「任务框还在加载」（等待中），后者才该说「这一节的帧挑不出活」（注意）。
            // 同族规矩见 AGENTS §2 #12（四态不许压成两态）与批次 61（把"为什么"做成读得回来的值）。
            allLoading: allStillLoading,
            rejects: rejects,
            // 批次 510／队列 #321：目录那一份证据**这一轮到底读没读**要自己说一句话
            // （⛔ 没读过就塌进「没有冲突」—— 那是 §2 第 12 条反对的那种压格）。
            // `catalogClaimed` 三形分开：数字 / `'NaN'`（有目录项读不出）/ `'no-item'`（没这一项）。
            catalogRead: !!catalogOnce,
            catalogClaimed: catalogOnce
              ? (catalogOnce.claimed === null ? 'no-item'
                : (isNaN(Number(catalogOnce.claimed)) ? 'NaN' : Number(catalogOnce.claimed)))
              : 'not-read',
            stateCells: stateCells
          });
        }
      }
      return null;
    },

    /**
     * 「每枚候选帧都被拒」这一句该不该再说一遍 —— 抽出来只因为它必须能被测：
     * 判据埋在 OCS 每秒一调的循环里，靠肉眼读不出"签名抖一下会不会绕过 30 秒地板"。
     * 规矩：从没记过就说；距上一条 >30 秒补一句（状态可能真变了）；
     * 签名变了**也要**距上一条 >5 秒 —— 只认签名不认时间就是刷屏的入口。
     */
    _jobRejectLogDue: function (signature, now) {
      var lastAt = Number(this._jobRejectLogAt || 0);
      if (!lastAt) return true;
      if (now - lastAt > 30000) return true;
      return signature !== this._jobRejectSignature && now - lastAt > 5000;
    },

    /**
     * 「每一枚候选帧都自己写着还没加载好」—— 面板要说「还在等」还是「挑不出活」就分在这一格。
     *
     * 抽出来只因为 `every` 在空数组上是 **true**：清单为空时若也算"都在加载"，
     * 界面会把"一帧都没找到"读成"再等一拍"，而那恰恰是该出声音的那一格。
     */
    _rejectsAllStillLoading: function (rejects) {
      if (!rejects || !rejects.length) return false;
      return rejects.every(function (item) {
        return !!(item && item.loading === 'frame-loading');
      });
    },

    /**
     * 「学习进度键」= 章节 id + 当前学习卡片 + 附件指纹。
     *
     * 用来判断 `nextUnit()` 到底有没有让页面往前走：三者都没变，就是**点了等于没点**。
     * 全空时返回空串（调用方据此关闭这道闸，避免在识别不出章节的页面上误判）。
     */
    _studyProgressKey: function () {
      var chapterId = '';
      try { chapterId = String(this._getCurrentChapterId() || ''); } catch (e) {}
      var cardKey = '';
      try { cardKey = String(this._getExplicitActiveLearningCardKey() || ''); } catch (e2) {}
      var fingerprint = '';
      try { fingerprint = String(this._getAttachmentFingerprint(this._getChaoxingAttachments()) || ''); } catch (e3) {}
      if (!chapterId && !cardKey && !fingerprint) return '';
      return chapterId + '|' + cardKey + '|' + fingerprint;
    },

    /**
     * 「点了下一节但页面没动」的**跨轮**记账（判据见 `_studyProgressKey`，用法见 `_ensureOcsStudyRunner`）。
     *
     * ⚠️ 这一格**故意不写进 `_resetRuntimeState()`**：`nextUnit()` 的最后一行就是那个重置，
     *    而这个计数要数的正是那一次点击 —— 写在被重置的字段上等于"每次数完立刻抹掉"，
     *    阈值永远到不了（批次 86 实测：进度键连续 7 轮不变、计数轮轮为 0）。
     * 清零只有两条路：进度键变了（页面真的走了），或这一轮有推进证据
     *（任务点判完成 / 进度快照变化）—— 都不是"匹配到了一个任务点"。
     */
    _nextUnitNoopMemo: function () {
      if (!this._nextUnitNoopStuck) this._nextUnitNoopStuck = { key: '', rounds: 0, notified: '' };
      return this._nextUnitNoopStuck;
    },

    _clearNextUnitNoop: function () {
      var memo = this._nextUnitNoopMemo();
      memo.key = '';
      memo.rounds = 0;
      memo.notified = '';
    },

    /**
     * 熔断那一拍「这一档停多久、要不要刷一次」的纯判据（批次 511／队列 #322）。
     *
     * ⚠️ 账落在会话账本而不是内存，理由与四本刷新账同一条（`_sessionLedgerUsable` 上面那段）：
     *   这一格最贵的动作就是刷新，而内存账活不过一次刷新 —— 记在内存里等于「每轮都能再刷一次」。
     * ⚠️ `prev` 只有「对象」与「null」两种形状：底座把「压根没账」与「账读不出」并成一格，
     *   所以没账那一格只能报 `absent-or-unreadable`，⛔ 不许在话里说成「这一节还没刷过」（#12）。
     * 换了节点（`other-key`）等于给它第二次机会：停手档从第一档重算、刷新预算重新有一发 ——
     * 代价是 A→B→A 来回卡时每一趟多刷一发，但每一趟都要先白转满三轮才轮得到它。
     */
    _nextNoopHoldPlan: function (now, prev, liveKey) {
      var key = String(liveKey || '');
      if (!key) return { cell: 'no-key', holds: 0, holdMs: 0, until: 0, reloadsSpent: 0, willReload: false };
      var obj = (prev && typeof prev === 'object') ? prev : null;
      var same = !!(obj && String(obj.key || '') === key);
      var holds = (same ? (Number(obj.holds) || 0) : 0) + 1;
      var reloadsSpent = same ? (Number(obj.reloadsSpent) || 0) : 0;
      var holdMs = Math.min(5 * 60000 * Math.pow(2, holds - 1), 30 * 60000);
      var willReload = reloadsSpent < 1;
      if (willReload) reloadsSpent += 1;
      return {
        cell: same ? 'repeat' : (obj ? 'other-key' : 'absent-or-unreadable'),
        holds: holds,
        holdMs: holdMs,
        until: now + holdMs,
        reloadsSpent: reloadsSpent,
        willReload: willReload
      };
    },

    /**
     * 每一拍那一格「还按着没按着」的纯判据（同上，无副作用）。
     * `arm:true` = 这一格不拦，允许重新起手；六格各占一格，其中 `unreadable`
     * 是「账上写着停手、可停到几点读不出来」—— 那一格宁可照常跑，也不许把页面永久按死。
     */
    _nextNoopHoldVerdict: function (now, prev, liveKey) {
      var key = String(liveKey || '');
      if (!key) return { cell: 'no-key', arm: true, holdMs: 0 };
      var obj = (prev && typeof prev === 'object') ? prev : null;
      if (!obj) return { cell: 'no-ledger', arm: true, holdMs: 0 };
      if (String(obj.key || '') !== key) return { cell: 'other-key', arm: true, holdMs: 0 };
      var until = Number(obj.until);
      if (!isFinite(until) || until <= 0) return { cell: 'unreadable', arm: true, holdMs: 0 };
      var remaining = until - now;
      if (remaining <= 0) return { cell: 'expired', arm: true, holdMs: 0 };
      return {
        cell: 'held',
        arm: false,
        holdMs: remaining,
        holds: Number(obj.holds) || 0,
        reloadsSpent: Number(obj.reloadsSpent) || 0
      };
    },

    /**
     * 熔断那一拍落账。返回判据那一格本体，让调用方把**同一份**读数写进 error payload ——
     * ⛔ 在 payload 里另算一遍时长（两处说法不一致这一族，批次 510 刚踩过）。
     */
    _armNextUnitHold: function (liveKey) {
      var now = Date.now();
      var prev = null;
      try { prev = this._readSessionLedger('omitone:next-noop-hold'); } catch (eR) {}
      var plan = this._nextNoopHoldPlan(now, prev, liveKey);
      if (!liveKey) return plan;
      try {
        this._writeSessionLedger('omitone:next-noop-hold', {
          key: liveKey,
          holds: plan.holds,
          until: plan.until,
          reloadsSpent: plan.reloadsSpent,
          armedAt: now
        });
      } catch (eW) {}
      return plan;
    },

    /**
     * `_ensureOcsStudyRunner` 起手那一格。老写法「已停止空转」之后停手只活了**一拍**：
     * 熔断那一格放倒 `_ocsStudyStarted` 就 return，而 `_runTick` 每拍都会重新问一次
     * `_ensureOcsStudyRunner()`（`64-tasks-loop.js` 那一格），于是每拍重新起一轮、
     * 重新扫一遍帧、重新打一句 `every candidate frame was rejected`
     *（现场 2026-12-27：熔断之后 5 分钟 40+ 轮）。
     *
     * @returns {boolean} true = 这一拍被停手账认领，不许重新起手
     */
    _holdNextNoopRunner: function () {
      var now = Date.now();
      // 真有活在跑（视频还在播、题还在做）就不算空转 —— 巡检掉了比多扫几轮贵（批次 190 那一族）。
      try { if (this._isActiveStudyJobPending('next-noop-hold')) return false; } catch (eP) {}
      var key = '';
      try { key = String(this._studyProgressKey() || ''); } catch (eK) {}
      var prev = null;
      try { prev = this._readSessionLedger('omitone:next-noop-hold'); } catch (eR) {}
      var verdict = this._nextNoopHoldVerdict(now, prev, key);
      if (verdict.arm) return false;
      if (now - (this._nextNoopHoldLogAt || 0) > 60000) {
        this._nextNoopHoldLogAt = now;
        emitRuntimeLog('warn', 'ocs study runner held after next-noop', {
          remainingSec: Math.ceil(verdict.holdMs / 1000),
          holds: verdict.holds,
          reloadsSpent: verdict.reloadsSpent,
          hint: '上一轮「点了下一节、页面没动」之后已经停手，这段时间不再重新起手 —— 不是还在找任务点。' +
            '约 ' + Math.ceil(verdict.holdMs / 60000) + ' 分钟后再看一眼；手动点一次下一节、' +
            '或把压着的那枚任务点做完，会立刻解除'
        });
      }
      return true;
    },

    /**
     * 「这一节的附件清单可能还没渲染完」给多长的发现窗口 —— 两条 runner 共用一份口径。
     *
     * ⚠️ 0 个附件**反而要等最久**。真实日志（2026-11-11，3.1 那一节 8 秒被翻过去）：
     *   13:15:33 `study begin {attachments:0}`
     *   13:15:36 `search job: every candidate frame was rejected {attachments:6,frames:1,…}`
     * 同一个 getter 三秒后读到 6 个 —— 也就是说"0"几乎从来不是"这一节没任务点"，
     * 而是"平台还没把卡片列表画出来"。旧公式 `min(3 + n*2, 10)` 在 n=0 时只给 **3 秒**：
     * 越是什么都没看见，就越快断定没活干，判据和事实正好相反。
     * 空窗的代价是多等 7 秒，翻过去的代价是整节的视频/测验一个字没动 —— 用户看到的
     * 就是「7.3的就直接跳过了」。
     */
    _taskDiscoveryWindowMs: function (attachmentCount) {
      // ⚠️ 必须夹住下界：负数会让 `3 + n*2` 变成负的，窗口终点落在过去 ——
      //   等于"立刻放弃"，比原来的 3 秒还糟（这条是集成测试 [18] ② 抓出来的）。
      var n = Math.max(0, Number(attachmentCount) || 0);
      return scaledMs((n === 0 ? 10 : Math.min(3 + n * 2, 10)) * 1000);
    },

    /**
     * 「这一帧自己说还没加载好」—— 批次 19-B。
     *
     * 同一天真页面两笔账，两种形状、同一个后果（整节被 `nextUnit` 翻过去）：
     *   13:15:36 `{attachments:6, sig.textLen:0}` —— 帧还是一张白纸
     *   13:41:33 `{attachments:6, sig.text:"正在为您加载文件..."}` —— 平台自己写着在加载
     * 13:41:33 那一轮**已经等满了 10 秒**（本批次前半段刚修的发现窗口）还是没等到，
     * 所以固定的秒数不够，必须认这个**正面证据**：帧里写着"正在加载"就不等于"这一节没任务点"。
     *
     * 成本封顶与 `_maybeHoldSkipForUnparsedQuiz` 同一套纪律：每张卡片只给一个窗口、
     * 同一窗口内不续期、用完放行 —— 不许把「跳过」换成另一种「磨蹭」。
     * 返回窗口终点（0 = 这一族不算还在加载，或本卡片的窗口已经用掉）。
     */
    _noteTaskFrameStillLoading: function (sig, src, hasInventory, taskish) {
      if (!sig) return 0;
      var text = String(sig.text || '');
      var saysLoading = /正在[^。\n]{0,8}加载|加载中|loading/i.test(text);
      var blank = !text.replace(/\s+/g, '') && !(Number(sig.qTotal) || 0) &&
        !(Number(sig.video) || 0) && !(Number(sig.answer) || 0) && !(Number(sig.pan) || 0);
      // 第四参缺省按「像任务帧」处理（老调用点与测试只传三个参）；
      // 明确不像（空白辅助 iframe：mindmap / reportFrame / popFrameId / voteIframe …）时，
      // 不许靠「有附件」这一条白等 —— 那是批次 253 现场量到的每节 15 秒空耗。
      var taskLike = taskish === undefined ? true : !!taskish;
      if (!saysLoading && !(blank && hasInventory && taskLike)) return 0;
      var now = Date.now();
      if (this._taskFrameLoadingUntil > now) return this._taskFrameLoadingUntil;
      var scope = '';
      try { scope = String(this._studyProgressKey() || (location.href + '|' + (this._getCurrentTitle() || ''))); } catch (eScope) {}
      if (scope && scope === this._taskFrameLoadingScope) return 0;
      this._taskFrameLoadingScope = scope;
      this._taskFrameLoadingUntil = now + Math.min(20000, scaledMs(15000));
      emitRuntimeLog('warn', 'task frame still loading, search window extended', {
        src: String(src || '').slice(0, 40),
        why: saysLoading ? 'loading-text' : 'blank-frame-with-attachments',
        taskish: taskLike,
        text: text.slice(0, 24),
        holdMs: this._taskFrameLoadingUntil - now,
        hint: '帧里还写着「正在加载」（或整张白纸、可清单上明明有任务点）—— 这不叫"这一节做完了"。' +
          '本张卡片只给这一个窗口，过期后照旧推进'
      });
      return this._taskFrameLoadingUntil;
    },

    /**
     * 发现窗口的一轮续期判定 —— **就地**改 `state`（`{startedAt, until, seen, budget}`），
     * 返回这一轮窗口终点**有没有被推后**（不是"有没有看到新附件"）。
     *
     * 抽出来只因为它必须能被测：「开跑读一次、三秒后断定这节没活」就是 3.1 整节
     * 被 `nextUnit` 翻过去的直接原因，而这段算术埋在 200 行的循环里没法断言。
     * 规矩：数量**只增不减**（少了不许缩窗，否则一个抖动就把窗口清零）、
     * 每多认一个任务点补一秒搜索预算（沿用原来的 `attachmentCount--` 语义）、
     * 窗口取「按数量续的窗」与「帧还在加载窗 `loadingUntil`」的**较大者**，
     * 再被 `startedAt + scaledMs(45000)` 硬顶夹住 —— 没有顶，清单抖动就等于这条
     * 循环永不超时，而一个永不超时的悬挂会杀死整个 tick 主循环。
     */
    _noteOcsDiscoveryTick: function (state, liveCount, now, loadingUntil) {
      var seen = Number(state.seen) || 0;
      var grew = (Number(liveCount) || 0) - seen;
      var want = Number(state.until) || 0;
      if (grew > 0) {
        state.seen = Number(liveCount) || 0;
        state.budget = (Number(state.budget) || 0) + grew;
        want = Math.max(want, now + this._taskDiscoveryWindowMs(state.seen));
      }
      var lu = Number(loadingUntil) || 0;
      if (lu > want) want = lu;
      if (want > (Number(state.startedAt) || 0) + scaledMs(45000)) {
        want = (Number(state.startedAt) || 0) + scaledMs(45000);
      }
      if (!(want > (Number(state.until) || 0))) return false;
      state.until = want;
      return true;
    },

    _ensureOcsStudyRunner: function () {
      if (this._ocsStudyStarted) return true;
      // 批次 511／队列 #322：熔断之后的「停手」活不过一拍，就是缺这一格。
      if (this._holdNextNoopRunner()) return true;
      var knowCardWin = this._getMainWindow();
      if (!knowCardWin) return false;
      var knowCardDoc = this._safeWinDoc(knowCardWin); // 跨域窗口裸读 .document 会抛 SecurityError
      if (!knowCardDoc) {
        this._markMainFrameCrossOrigin();
        return false;
      }
      this._ocsStudyStarted = true;
      // ⚠️ 这一轮的身份。循环的**每个出口**都要把旗子放倒 —— 现场实测（2026-11-28）：
      // `nextUnit()` 走「课程尽头探针 pending、这一拍先认领」那条路时会在
      // `_resetRuntimeState()` 之前 return，而老实现只在异常/几个特定出口清旗；
      // 循环正常跑完后旗子留在 true，`_ensureOcsStudyRunner` 从此每次直接 return true，
      // 整页再也不开新一轮（现场读回：旗子 true、10 分钟一条 `study begin` 都没有）。
      // 令牌保证迟到的旧循环不会把**新**一轮的旗子放倒。
      var runToken = {};
      this._ocsStudyRunToken = runToken;
      var version = this._runtimeVersion || 0;
      var self = this;
      (async function () {
        try {
          await sleep(3000);
          if (version !== self._runtimeVersion) return;

          var searchedJobs = [];
          var seenInventory = (self._getChaoxingAttachments() || []).length;
          // 发现窗口的状态收在一个对象里，续期算术交给 `_noteOcsDiscoveryTick`（能断言）。
          var discovery = {
            startedAt: Date.now(),
            until: 0,
            seen: seenInventory,
            budget: seenInventory
          };
          discovery.until = discovery.startedAt + self._taskDiscoveryWindowMs(seenInventory);
          emitRuntimeLog('info', 'study begin', {
            attachments: seenInventory,
            windowMs: discovery.until - discovery.startedAt
          });

          while (version === self._runtimeVersion) {
            // ⚠️ 心跳：这是个**开放条件**的循环（等页面版本号变化才退出），
            //    里面还有 await job.func()（可能是一次完整的答题/文档任务）。
            //    不刷心跳会让"正常在推进的一轮"被看门狗当成卡死。
            self._tickProgress('ocs study loop');
            if (self._isActiveStudyJobPending('ocs-runner-active-job')) {
              // ⚠️ **现场学习页真正待着的就是这一格**（2026-11-20 现场只读量回：`_ocsStudyStarted`
              // 为真 → `_runTick` 每拍在 `_ensureOcsStudyRunner()` 那一格 return，走不到下面
              // `_isPlaying` 那一格；而同一刻 `_checkInterval` 是 null、`_isPlaying` 与
              // `_activeMediaJobPending` 都是真 —— 一支 22 分钟的视频就这么按 1x 白播）。
              // 所以巡检掉了要在这里捡回来。⚠️ 别去 `_runTick` 的 `if (this._isPlaying)` 那一格装 ——
              // 现场量回那一行一次都没执行过（就是上面那两句）；另一格形状（没有可读 `#iframe` 的页面）
              // 由 `62-tasks-run.js` 的 `ocs-style-active-job` 管，两处共用真源 `_rearmMediaGuardIfLost`。
              self._rearmMediaGuardIfLost('ocs-runner-active-job');
              await sleep(1000);
              continue;
            }
            var job = self._searchChaoxingJobOcs(searchedJobs);
            if (job && job.func) {
              var trackBeforeRun = job.kind !== 'quiz';
              if (trackBeforeRun) {
                searchedJobs.push({
                  mid: job.mid || '',
                  jobid: job.jobid || '',
                  name: job.name || ''
                });
              }
              // ⚠️ 「匹配到任务点」**不再**清零"点下一节没反应"的记账（批次 86）。
              // 现场（2026-11-16）：最后一节压着一份**平台判已结束**的问卷调查，每轮都匹配得到它、
              // 点开、发现一个可勾的选项都没有、进冷却 —— 旧写法在这里当成"有活干"把账清了，
              // 于是那节永远走不到尽头判定，换课判据一次都没被问过。
              // 现在只在下面**有推进证据**的那两格清零（任务点判完成 / 进度快照变了）。
              // 同一份任务点被**每秒**重复匹配时不再刷屏。
              // 实测（2026-10-17）：答题链路的"无进展"窗口是 60 秒，期间每秒都会重新匹配一次，
              // 于是「study matched job」也每秒一条，把日志缓冲刷满。
              var matchedLogKey = String(job.jobid || job.name || '');
              var matchedLogNow = Date.now();
              if (matchedLogKey !== self._matchedJobLogKey || matchedLogNow - (self._matchedJobLogAt || 0) > 10000) {
                self._matchedJobLogKey = matchedLogKey;
                self._matchedJobLogAt = matchedLogNow;
                emitRuntimeLog('info', 'study matched job', { kind: job.kind, name: job.name, workType: job.workType });
              }
              await job.func();
              if (version !== self._runtimeVersion) return;

              // 只在**有证据**时才判定任务点卡住：
              //   - 已完成 → 清零计数，避免历史值影响后续判断
              //   - 未完成且**两次进度快照完全一致** → 认定卡住，计数
              //   - 未完成但探测不到进度（快照为空）→ 一律不计
              // 绝不能简单用"没完成"来计数：长视频一次本来就跑不完，
              // 那样会让必做任务点被误跳过。
              var jobKey = self._taskPointKey(job);
              if (self._isJobCompleted(job)) {
                // 推进证据之一：这个任务点这轮真的被平台认成完成了
                self._clearNextUnitNoop();
                if (jobKey) {
                  if (self._taskAttempts) delete self._taskAttempts[jobKey];
                  if (self._taskProgress) delete self._taskProgress[jobKey];
                  // 完成的那一枚把故障时间戳一起交回：宽限窗只在卡住那一拍才清账，
                  // 不删的话这枚的旧时刻会一直躺在内存里，撞上同名重排就成了假过期。
                  if (self._taskFaultSince) delete self._taskFaultSince[jobKey];
                }
              } else if (jobKey) {
                var snapshot = self._taskProgressSnapshot(job);
                if (!self._taskProgress) self._taskProgress = Object.create(null);
                var previous = self._taskProgress[jobKey];
                self._taskProgress[jobKey] = snapshot;
                if (snapshot && previous !== undefined && snapshot === previous) {
                  self._countTaskIncomplete(job, 'stuck-no-progress');
                } else if (snapshot && previous !== undefined) {
                  // 推进证据之二：进度快照变了 = 这一轮确实往前挪了一点
                  self._clearNextUnitNoop();
                }
              }

              if (job.kind === 'quiz' && self._isQuizLearningPending(job.doc || null)) {
                await sleep(1000);
                continue;
              }
              if (!trackBeforeRun) {
                searchedJobs.push({
                  mid: job.mid || '',
                  jobid: job.jobid || '',
                  name: job.name || ''
                });
              }
              await sleep(1000);
              continue;
            }
            if (discovery.budget > 0) {
              discovery.budget--;
              await sleep(1000);
              continue;
            }
            // ⚠️ 每一轮重新问一次附件清单：**看到新的就续窗**。
            //   只在开跑那一刻读一次，就是 13:15:33 那次「读 0 → 3 秒后断定这节没活 →
            //   整节被 nextUnit 翻过去」的直接原因（同一刻 `_searchChaoxingJobOcs`
            //   自己读到的是 6 个 —— 一个函数两个口径，慢的那一个说了算）。
            var liveInventory = 0;
            try { liveInventory = (self._getChaoxingAttachments() || []).length; } catch (eInv) {}
            var grewFrom = discovery.seen;
            if (self._noteOcsDiscoveryTick(discovery, liveInventory, Date.now(), self._taskFrameLoadingUntil)) {
              if (discovery.seen > grewFrom) {
                emitRuntimeLog('info', 'study inventory grew', {
                  from: grewFrom, to: discovery.seen,
                  waitedMs: Date.now() - discovery.startedAt,
                  windowMs: discovery.until - Date.now(),
                  hint: '开跑时清单还是空的，中途才渲染出来 —— 发现窗口按新数量续期，' +
                    '别把「还没画出来」读成「没任务点」。这一轮真正多等了多久，看 windowMs'
                });
              }
            }
            if (Date.now() < discovery.until) {
              await sleep(1000);
              continue;
            }
            if (self._isActiveStudyJobPending('ocs-runner')) {
              await sleep(1000);
              continue;
            }
            break;
          }

          if (version !== self._runtimeVersion) return;
          if (self._isQuizLearningPending(null)) {
            if (self._isQuizApiUnavailable()) {
              self._skipQuizForApiUnavailable(null, null);
              if (version !== self._runtimeVersion) return;
            } else if (!self._quizInProgress && !self._quizAnswered) {
              emitRuntimeLog('info', 'study fallback quiz handler', { searchedCount: searchedJobs.length });
              await self._handleQuiz(null);
              if (version !== self._runtimeVersion) return;
            }
            if (!self._isQuizLearningPending(null)) {
              emitRuntimeLog('info', 'study quiz fallback completed', { searchedCount: searchedJobs.length });
            } else {
            // 把"卡在哪几题"一起带上：只有 searchedCount 的话，看不出是
            // "模型没答上"还是"答上了但填不进 DOM"（实测 25 题只填 23 题，
            // 两种日志一模一样，只能靠人肉数题）。
            var pendingDesc = self._describePendingQuizQuestions(null);
            // ⚠️ **数不出具体待答题时不许 hold**（批次 9-C）。
            // 现场：真实日志 00:45:59 → 00:46:16 连磨两轮 `study hold quiz before finish
            // {pending:{total:0}}`，最后是页面自己刷新才走通 —— 用户看到的"在已经做完的
            // 界面磨蹭很久"就是这两轮。`_isQuizLearningPending` 走的是「页面上有题的形状」
            // 那类宽判据（`_hasActiveQuizSubmitForm` / `_detectQuiz`），而 `_extractQuestions`
            // 一道容器都没收着，于是**为 0 道题按住整节**。
            // 「该不该 hold」抽成判据 `_shouldHoldQuizBeforeFinish`（批次 9-C）——
            // 留在这一大坨循环里它没法直接测，而它恰好是"卡住整节"与"照常推进"的分岔口。
            if (self._shouldHoldQuizBeforeFinish(pendingDesc)) {
              emitRuntimeLog('info', 'study hold quiz before finish', {
                searchedCount: searchedJobs.length,
                pending: pendingDesc
              });
              self._ocsStudyStarted = false;
              return;
            }
            emitRuntimeLog('warn', 'study quiz hold skipped: nothing pending to wait for', {
              searchedCount: searchedJobs.length,
              pending: pendingDesc,
              hint: '判据说还有题要做、但一道具体的待答容器都数不出来 —— 继续 hold 只会按住这一节；为什么数不出来见上一条 quiz scan 诊断的 dropStages'
            });
            }
          }
          if (self._isActiveStudyJobPending('ocs-finish-check')) {
            while (version === self._runtimeVersion && self._isActiveStudyJobPending('ocs-finish-check')) {
              self._tickProgress('ocs wait finish-check');
              await sleep(1000);
            }
            if (version !== self._runtimeVersion) return;
          }
          if (self._isQuizLearningPending(null)) {
            if (self._isQuizApiUnavailable()) {
              self._skipQuizForApiUnavailable(null, null);
              if (version !== self._runtimeVersion) return;
            }
          }
          if (self._isQuizLearningPending(null)) {
            emitRuntimeLog('info', 'study hold quiz before next', { searchedCount: searchedJobs.length });
            self._ocsStudyStarted = false;
            return;
          }
          // ⚠️ 「我这条链没活」推不出「这一节做完了」（批次 20-D）。
          // 讨论任务点压根不建 job：它的类型 `_kindFromAttachment` 认不出来，
          // 上面那关就把它拒了（拒绝原因现在会明说"由讨论链路处理"），
          // 于是**挂着三个没发帖的讨论的页面**在这里读出来就是 `searchedCount:0`
          // → 翻页。实测 22:46:46 / 22:47:08 每二十秒翻一次，而平台一步都不认。
          // 该不该为讨论按住，判据在讨论域的 `_shouldHoldDiscussionBeforeFinish`
          // （带预算、带"一份文档最多烧两个预算"的兜底 —— 按住不放比翻过去更糟）。
          var discHold = self._shouldHoldDiscussionBeforeFinish();
          if (discHold.hold) {
            emitRuntimeLog('info', 'study hold discussion before finish', {
              searchedCount: searchedJobs.length,
              pending: discHold.pending,
              total: discHold.total,
              reason: discHold.reason,
              heldMs: discHold.heldMs,
              budgetMs: discHold.budgetMs
            });
            self._ocsStudyStarted = false;
            return;
          }
          if (discHold.pending > 0) {
            emitRuntimeLog('warn', 'study discussion hold spent, advance anyway', {
              searchedCount: searchedJobs.length,
              pending: discHold.pending,
              total: discHold.total,
              reason: discHold.reason,
              heldMs: discHold.heldMs,
              spent: discHold.spent,
              hint: '还有讨论任务点没落地，但为它按住的预算已经烧完（或已封顶）—— 照常推进。反复出现说明讨论链路自己发不出去，看 discussion reply not confirmed / discussion nothing pending 那两条'
            });
          }
          // `searchedCount:0` 单独一句没法回答「凭什么说这一节做完了」——
          // 把窗口读数一起落下：这一轮到底等过几个附件、等了多久，一眼分得开
          // "真的空章节"与"清单压根没渲染出来"（2026-11-11 的 3.1 是后者）。
          emitRuntimeLog('info', 'study finished on page', {
            searchedCount: searchedJobs.length,
            attachments: discovery.seen,
            waitedMs: Date.now() - discovery.startedAt
          });
          if (self.configs.autoNext) {
            await sleep(5000);
            if (version !== self._runtimeVersion) return;
            while (version === self._runtimeVersion && self._isActiveStudyJobPending('ocs-next-check')) {
              self._tickProgress('ocs wait next-check');
              await sleep(1000);
            }
            if (version !== self._runtimeVersion) return;
            if (self._isQuizLearningPending(null)) {
              if (self._isQuizApiUnavailable()) {
                self._skipQuizForApiUnavailable(null, null);
                if (version !== self._runtimeVersion) return;
              }
            }
            if (self._isQuizLearningPending(null)) {
              emitRuntimeLog('info', 'study hold quiz before delayed next', { searchedCount: searchedJobs.length });
              self._ocsStudyStarted = false;
              return;
            }
            // ⚠️ 防「点了下一节、页面却根本没动」的空转。
            //
            // 现场（2026-10-17 实测）：本卡片还压着一个没做完的任务点（题目），
            // 平台就不让往下走 —— `nextUnit()` 点了等于没点，于是 15 秒一轮无限循环，
            // 而日志里只有反复的 `study begin` / `study finished on page`，
            // 完全看不出"其实一步都没走"。用户看到的就是「跳过题目卡住」。
            //
            // 判据：连续 3 轮准备点下一节时，「学习进度键」**完全相同**
            //（章节 + 学习卡片 + 附件指纹三者都没变 = 前一次点击没起作用）。
            // 真的往前走了，键必然变，所以不会误伤。
            //
            // ⚠️ 记账挂在 `_nextUnitNoopMemo()` 那个**跨轮**对象上，不挂在会被清掉的字段上（批次 86）。
            //    `nextUnit()` 的最后一行就是 `_resetRuntimeState()` —— 这个计数要数的正是那一次点击，
            //    而点击自己把账抹了。实测（2026-11-16，最后一节压着已结束的问卷）：
            //    连续 7 轮进度键一模一样（`distinctKeys:1`），计数却轮轮被抹回 `0` ——
            //    「连着 3 轮」这个阈值结构上到不了，下面的尽头判定一次都没被问过，
            //    用户看到的就是「这一门刷完了却不走下一门」。
            var progressKey = self._studyProgressKey();
            var noop = self._nextUnitNoopMemo();
            if (!progressKey) {
              self._clearNextUnitNoop();
            } else if (progressKey !== noop.key) {
              self._clearNextUnitNoop();
              noop.key = progressKey;
            } else {
              noop.rounds = (noop.rounds || 0) + 1;
            }
            if (noop.rounds >= 3) {
              // 批次 82-A：先问一句「这门课是不是到尽头了」，再决定要不要喊"卡住"。
              // 旧写法在**最后一节**上打的也是这条 error（「本学习卡片上还有没做完的任务点」），
              // 而那时候这门课一个小节都没剩 —— 用户看到的就是「刷完了却被告知卡住了，
              // 后面什么都不会发生」。目录那本账（`_catalogCourseScan`）分得开这两种形状。
              if (self._leaveFinishedCourse('next-noop')) {
                self._ocsStudyStarted = false;
                return;
              }
              // 批次 511／队列 #322：老写法到这一格为止做的事只有一件 —— 把 `_ocsStudyStarted`
              // 放倒。而 `_runTick` 每拍都会重新问一次 `_ensureOcsStudyRunner()`，于是下一拍
              // 整轮重新起：重新扫帧、重新打 `every candidate frame was rejected`。
              // 现场 2026-12-27 20:05:56 打完「已停止空转」，到 20:10:15 还在打那一句，5 分钟 40+ 轮。
              // 停手必须落在**跨轮的账**上才叫停手（§2 第 13 条：这一族的记账不许被同一轮动作清零）。
              var hold = self._armNextUnitHold(progressKey);
              // `notified` 从此按「进度键 + 第几档」记：同一档只喊一次，但停手档加深
              //（5→10→20→30 分钟）与真的又刷了一发都是新话，⛔ 让它哑在原地上。
              var holdStamp = progressKey + '|' + hold.holds;
              if (noop.notified !== holdStamp) {
                noop.notified = holdStamp;
                emitRuntimeLog('error', 'study stuck: 下一节点了没反应，已停止空转', {
                  rounds: noop.rounds,
                  attachments: discovery.seen,
                  // #318：停掉空转正是「到点没人驱动交卷」那一发的落点。
                  // 这里只把窗口状态带上（⛔ 改停摆判定），让现场读得出「不是没交，是没人去交」。
                  quizReview: (typeof self._quizReviewWindowLive === 'function')
                    ? (function (w) { return { state: (w && w.state) || 'unreadable', remainingMs: (w && w.remainingMs != null) ? w.remainingMs : -1 }; })(self._quizReviewWindowLive())
                    : { state: 'unreadable', remainingMs: -1 },
                  // 停手多久、刷不刷，都从上面那一格读回来 —— ⛔ 在这里另算一遍（两处说法不一致）。
                  hold: {
                    seconds: Math.round(hold.holdMs / 1000),
                    holds: hold.holds,
                    cell: hold.cell,
                    reloadsSpent: hold.reloadsSpent,
                    willReload: hold.willReload
                  },
                  hint: '本学习卡片上还有没做完的任务点，平台因此不让往下走。请手动处理它（例如把这道题做完交卷）；' +
                        '处理完会自动继续，也可在控制台执行 xxtAI.next() 手动推进' +
                        (progressKey ? '（这一节先按住 ' + Math.round(hold.holdMs / 60000) + ' 分钟不再空转' +
                          (hold.willReload ? '，其间插件自己刷新一次这一页试试水' : '，刷新预算已经用掉，只按不刷') +
                          '）' : '（进度键读不出，这一发只喊不停手）')
                });
              }
              self._ocsStudyStarted = false;
              // ⚠️ 语句顺序是硬要求：上面那条 error 打完了才许刷 —— 反过来这一发可能压根进不了日志流。
              if (hold.willReload) self._reloadBlockedPage();
              return;
            }
            emitRuntimeLog('info', 'study next unit', { searchedCount: searchedJobs.length });
            self.nextUnit();
          }
        } catch (e) {
          self._ocsStudyStarted = false;
          emitRuntimeLog('error', 'study runner error', { message: e && e.message ? e.message : String(e) });
          throw e;
        } finally {
          if (self._ocsStudyRunToken === runToken) {
            self._ocsStudyStarted = false;
            self._ocsStudyRunToken = null;
          }
        }
      })();
      return true;
    },

    _searchChaoxingJob: function (searchedJobs, opts) {
      var attachments = this._getChaoxingAttachments();

      var jobs = [];
      var startDoc = document || this._getMainDocument();
      if (!startDoc) {
        emitRuntimeLog('warn', 'search job: no main document');
        return null;
      }

      try {
        var directFrames = startDoc.querySelectorAll('iframe.ans-attach-online, iframe.ans-insertvideo-online, iframe[class*="insertdoc"], iframe[class*="insertvideo"]');
        for (var df = 0; df < directFrames.length; df++) {
          var directFrame = directFrames[df];
          var directFallbackJob = this._buildFrameFallbackJob(directFrame);
          if (!directFallbackJob) continue;

          var directFrameData = this._getChaoxingFrameData(directFrame, directFrame.contentWindow || null);
          var directAttachment = this._matchChaoxingAttachment(attachments, directFrameData);
          if (directAttachment) {
            directFallbackJob.attachment = directAttachment;
            directFallbackJob.name = this._getChaoxingJobName(directAttachment);
            directFallbackJob.workType = this._getAttachmentWorkType(directAttachment);
            if (this._isDocumentFrameFinished(directFallbackJob.doc) ||
              (directFallbackJob.kind === 'quiz' && this._isQuizPassedOrFinished(directFallbackJob.doc))) {
              directFallbackJob.workType = 'finished';
            }
          }
          jobs.push(directFallbackJob);
        }
      } catch (eDirect) {}

      this._walkFrames(startDoc, function (frame) {
        try {
          var win = frame.contentWindow;
          var doc = win && win.document;
          var elements = this._detectChaoxingJobElements(doc);
          if (!elements) {
            var fallbackJob = this._buildFrameFallbackJob(frame);
            if (fallbackJob) jobs.push(fallbackJob);
            return;
          }

          var frameData = this._getChaoxingFrameData(frame, win);
          var attachment = this._matchChaoxingAttachment(attachments, frameData);
          if (!attachment) {
            var syntheticJob = this._buildSyntheticChaoxingJob(frame, win, doc, elements);
            if (syntheticJob) {
              emitRuntimeLog('info', 'synthetic job created', { kind: syntheticJob.kind, name: syntheticJob.name });
              jobs.push(syntheticJob);
            }
            return;
          }

          // 仲裁走唯一那一份顺序（原来这里手抄的链把 documentJob 排在 timereader /
          // pptWithAudio **之前** —— 与 OCS 路由那份顺序已经不一致，正是"两份顺序必漂移"的现场）
          var kind = this._kindFromChaoxingElements(elements, attachment, doc) || 'other';

          var workType = this._getAttachmentWorkType(attachment);
          if (this._isDocumentFrameFinished(doc) || (kind === 'quiz' && this._isQuizPassedOrFinished(doc))) {
            workType = 'finished';
          }
          var hasTaskMarker = !!(frame.parentElement && frame.parentElement.querySelector('.ans-job-icon, .ans-task-icon, .task-condition, [aria-label*="任务点"], [aria-label*="未完成"]'));

          jobs.push({
            frame: frame,
            win: win,
            doc: doc,
            attachment: attachment,
            kind: kind,
            workType: workType,
            name: this._getChaoxingJobName(attachment),
            jobid: frameData.jobid || frameData._jobid || '',
            hasTaskMarker: hasTaskMarker,
            visible: visible(frame) || !!(frame.parentElement && visible(frame.parentElement))
          });
        } catch (e) {}
      }.bind(this), 0);

      var self = this;
      jobs = jobs.filter(function (job) {
        if (searchedJobs && searchedJobs.length) {
          var mid = (job.attachment && job.attachment.property && job.attachment.property.mid) || '';
          var fingerprint = mid || job.jobid || job.name;
          if (fingerprint && searchedJobs.some(function (item) {
            return String(item.mid || item.jobid || item.name || '') === String(fingerprint);
          })) return false;
        }
        if (job.workType === 'job') return true;
        if (job.workType === 'finished') return !!self.configs.restudy;
        return false;
      });

      if (!jobs.length && attachments.length) {
        for (var ai = 0; ai < attachments.length; ai++) {
          var attachmentJob = this._buildAttachmentOnlyJob(attachments[ai]);
          if (!attachmentJob) continue;
          if (this._isJobAlreadySearched(attachmentJob, searchedJobs)) continue;
          if (attachmentJob.workType === 'job' ||
            (attachmentJob.workType === 'finished' && !!this.configs.restudy)) {
            emitRuntimeLog('info', 'attachment-only job created', { kind: attachmentJob.kind, name: attachmentJob.name, workType: attachmentJob.workType });
            jobs.push(attachmentJob);
          }
        }
      }

      if (!jobs.length) {
        // 空章节时这个方法一次 tick 会被调好几次，原来每条都写日志 ——
        // 实测 5 秒能刷 8 条 warn，把 200 条环形缓冲冲掉一大截。
        //
        // ⚠️ 批次 55-B：**只有"这一页到底有没有活干"的那个决策点该说话**。
        // `_locateDocumentTask()` 只是**问一句**"这页有没有文档任务"，而它每一拍都会被
        // `_isTextOnly()` 调到（`_runTick` 尾部那个纯文本页跳过分支，64-tasks-loop.js:301）。
        // 现场实测（2026-11-14，`.workbuddy/field-ring59.txt`，视频正在播的一节）：
        // 这句话 896 秒里打了 **62 条 = 200 条环的 31%**，中位间隔 6 秒（每拍一条被 5 秒闸拦剩的）；
        // 而调度器那句 `study no runnable job` **一条都没有** —— 它在
        // `_isActiveStudyJobPending()`（62-tasks-run.js:482）就提前返回了，压根走不到 487 行。
        // 也就是说这 62 条**全部来自"问一句"那一路**。症状在眼睛上：
        // 一个本来正常的等待状态，把右下角那颗点顶成「注意」。
        if (!(opts && opts.query)) {
          var emptyNow = Date.now();
          if (!this._searchEmptySince) this._searchEmptySince = emptyNow;
          // ⚠️ 批次 89：**这一页压根不可能挂任务清单时，这句闭嘴。**
          // 用户中心（`i.mooc.chaoxing.com/space/index`）现场实测 `emptyForMs` 涨到
          // 12,034,503 毫秒 —— 3.3 小时里每 20 秒说一次「清单还没挂上来，我还在等」，
          // 而它永远不会有；200 条日志环里它一家占 48 条（24%）。
          // 那一页该留的声音是 `study idle declined`（每 120 秒一条、带当前地址），它没动。
          // 判据见 `_pageCouldHoldTaskList`：DOM 形状**或**网址属于课程那一族，两边都不像才静音 ——
          // 网址那一半是保住「真刷课页刚加载、标记还没长出来」那种最该留话的时刻。
          // 上面的 `_searchEmptySince` 记账照旧不动：它是跨拍的表，静音不等于忘记。
          // 节流 5 秒 → 20 秒，与 `study no runnable job` 用同一把尺：
          // 同一份证据窗经不起两句同义的话各刷各的。
          if (this._pageCouldHoldTaskList() &&
            (!this._lastSearchEmptyLogAt || emptyNow - this._lastSearchEmptyLogAt > 20000)) {
            this._lastSearchEmptyLogAt = emptyNow;
            var emptyMeta = {
              attachments: attachments.length,
              searchedCount: (searchedJobs && searchedJobs.length) || 0,
              emptyForMs: emptyNow - this._searchEmptySince
            };
            if (attachments.length) {
              // 任务清单挂着、却挑不出一个能做的 —— 这才真该「注意」。
              emitRuntimeLog('warn', 'search job: attachments exist but no runnable job', emptyMeta);
            } else {
              // 0 个附件 = 这一页还没把任务清单挂上来，属于"还在等"，不是故障。
              // 真出事另有其人，且都还是 warn / error：`study no runnable job`（确实没活干）、
              // `media has no source, release pending`（视频始终没地址）、
              // `study stuck: 本节没有可识别的任务`（点了前进也不动）。
              emitRuntimeLog('info', 'search job: no attachments and no synthetic job', emptyMeta);
            }
          }
        }
        return null;
      }

      var kindWeight = {
        video: 0,
        quiz: 1,
        read: 2,
        document: 2,
        timereader: 2,
        'ppt-audio': 2,
        vote: 3,
        hyperlink: 3,
        other: 4
      };

      jobs.sort(function (a, b) {
        var markerDiff = Number(!!b.hasTaskMarker) - Number(!!a.hasTaskMarker);
        if (markerDiff) return markerDiff;

        var workDiff = (a.workType === 'job' ? 0 : a.workType === 'not-job' ? 1 : 2) - (b.workType === 'job' ? 0 : b.workType === 'not-job' ? 1 : 2);
        if (workDiff) return workDiff;

        return (kindWeight[a.kind] || 99) - (kindWeight[b.kind] || 99);
      });

      this._searchEmptySince = 0;   // 挑出活干了 —— 「这一节多久没活」那把表重新起算
      emitRuntimeLog('info', 'search job matched candidates', { count: jobs.length, first: jobs[0] ? { kind: jobs[0].kind, name: jobs[0].name, workType: jobs[0].workType } : null });
      return jobs[0] || null;
    },

    _getVisibleTaskCompletionState: function () {
      var tasks = this._collectVisibleTaskFrames();
      return {
        hasTasks: tasks.length > 0,
        allFinished: tasks.length > 0 && tasks.every(function (task) { return !!task.finished; })
      };
    },

    _isActiveDocumentPending: function (reason) {
      if (!this._activeDocumentJobPending) return false;
      var handled = false;
      try {
        handled = this._handleDocumentTask(this._activeDocumentJobDoc || null);
      } catch (e) {
        emitRuntimeLog('warn', 'document pending check failed', { reason: reason || '', message: e && e.message ? e.message : String(e) });
      }
      if (!this._activeDocumentJobPending) return false;
      if (!handled) {
        this._activeDocumentJobPending = false;
        this._activeDocumentJobManaged = false;
        this._activeDocumentJobDoc = null;
        return false;
      }
      var now = Date.now();
      if (!this._documentWaitLogAt || now - this._documentWaitLogAt > 5000) {
        this._documentWaitLogAt = now;
        emitRuntimeLog('info', 'document pending, delay next job', { reason: reason || '' });
      }
      return true;
    },

    _isActiveStudyJobPending: function (reason) {
      if (this._isActiveMediaPending(reason || 'study-job')) return true;
      if (this._isActiveDocumentPending(reason || 'study-job')) return true;
      return false;
    },
