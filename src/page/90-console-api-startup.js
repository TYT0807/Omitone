/* ==========================================================================
 * Omitone page.js 片段 15/15 —— app 收尾 / window.xxtAI 控制台入口 / 启动
 * 原 page.js 第 9677–9898 行
 *
 * ⚠️ 本文件不是独立的 JS —— 它是 page.js 的一段切片，单独看必然语法错误。
 *    根目录的 page.js 由 tools/concat-page.js 按文件名排序拼接而成（npm run concat）。
 *    改这个域请改本文件，然后跑 npm run concat；直接改根目录 page.js 会被覆盖。
 *
 * **本文件以 `};` 开头**（闭合 app 对象字面量），随后是 window.xxtAI 与启动逻辑
 * window.xxtAI 是给用户的手动调试入口 —— **必须保留**（有些方法"看起来没人调用"，
 * 其实是被用户手动调的，别当成死代码删掉）。目前共 10 个：
 *   reload（重读配置）、next（下一节）、skipQuiz（跳过当前答题）、diagnose（题目扫描诊断）、
 *   scanQuiz（只抽题不答题）、diagnosePopup（弹题诊断）、taskGiveUpList（看放弃名单）、
 *   clearTaskGiveUp（清放弃名单，让用户能重试）、clearDiscussionDone（清"讨论已发"名单）、
 *   probe（只读探针：这一节插件眼里还剩什么，一次打全）
 * 本段没有 app 方法 —— 这 10 个挂在 window.xxtAI 上，不在 app 对象里
 * ========================================================================== */
// @omitone-part-header-end
  };

  function shouldAutoStart() {
    var root = document.documentElement;
    if (!root) return false;
    var flag = root.getAttribute(AUTO_START_ATTR) === '1';
    if (flag) root.removeAttribute(AUTO_START_ATTR);
    return flag;
  }

  var defaultConfig = mergeConfig({ hasApiKey: false, autoNext: true, enableQuiz: false });
  app.configs = defaultConfig;
  window._xxtApp = app;
  // B1：同一文档重注入时，SW 用这个实例号区分“同一份页面又点了一次提交”和“重载后的新页面”。
  app._pageInstanceId = String(INSTANCE_ID);
  // B1：页面加载就把 SW 记的「提交卡死、这一卷要跳过」账读回来；读不到按没有账处理。
  if (app && typeof app._loadQuizSubmitHung === 'function') app._loadQuizSubmitHung();

  // ⚠️ 这里**不再**弹那张居中的「开始 / 关闭」卡片（批次 146）。
  // 启动入口只留插件弹窗的「开始运行」：它先写 xxtRunning、再带续跑标记重新注入，
  // 走的就是下面 shouldAutoStart() 那一条。两处都能启动而状态只有一处更新，
  // 用户看到的是「页面弹的卡片和插件弹窗说的话不一样」。
  function startIfMarked(config) {
    app.configs = mergeConfig(config || defaultConfig);
    if (shouldAutoStart()) app.run();
  }

  bridgeSend('get_config').then(startIfMarked, function () { startIfMarked(null); });

  var preventPause = function (event) {
    event.stopPropagation();
    event.preventDefault();
  };

  var resumeNow = function () {
    if (app && typeof app._tryResumePlayback === 'function') app._tryResumePlayback('page-event');
  };

  document.addEventListener('mouseleave', preventPause);
  window.addEventListener('mouseleave', preventPause);
  document.addEventListener('mouseout', preventPause);
  window.addEventListener('mouseout', preventPause);
  window.addEventListener('blur', resumeNow);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) resumeNow();
  });

  window.xxtAI = {
    // 手动入口：只把弹窗里改过的配置重新读进内存（批次 146 之后不再弹卡片，
    // 启动一律走弹窗的「开始运行」）。返回配置本身，方便在控制台直接看。
    reload: function () {
      return bridgeSend('get_config').then(function (config) {
        app.configs = mergeConfig(config || defaultConfig);
        emitRuntimeLog('info', 'config reloaded (manual)', { autoNext: app.configs.autoNext !== false, enableQuiz: !!app.configs.enableQuiz, hasApiKey: !!app.configs.hasApiKey });
        return app.configs;
      });
    },
    next: function () {
      if (app) app.nextUnit();
    },
    skipQuiz: function () {
      if (app) app._skipQuiz();
    },
    /**
     * 题目扫描诊断。扫不到题时在页面控制台执行 `xxtAI.diagnose()`，
     * 返回值会直接打印出来，同时写入运行日志（popup → 查看日志 可以看到）。
     * 把这段输出发出来就能定位是哪一环断了。
     */
    diagnose: function () {
      if (!app) return null;
      var report = app._diagnoseQuestionScan(null);
      emitRuntimeLog('info', 'quiz scan diagnosis (manual)', report);
      console.log('[Omitone] quiz scan diagnosis:', report);
      console.log(JSON.stringify(report, null, 2));
      return report;
    },
    /**
     * 清空"已经发过的讨论"名单。
     *
     * 什么时候用：某个讨论明明没发出去（或没发成功），但插件把它记成了已做 ——
     * 这时这一页的讨论就不会再被尝试。清掉之后刷新页面，它会重新扫一遍。
     * （名单存在 localStorage 的 `omitone_discussion_done`，24 小时自动过期。）
     */
    clearDiscussionDone: function () {
      if (!app) return false;
      try {
        localStorage.removeItem(app._discussionStoreKey);
        emitRuntimeLog('info', 'discussion done list cleared (manual)', {});
        console.log('[Omitone] 已清空"讨论已发"名单，刷新页面会重新扫一遍');
        return true;
      } catch (e) {
        return false;
      }
    },
    /** 手动跑一次题目抽取，返回抽到的题目数组（不答题、不提交）。 */
    scanQuiz: function () {
      if (!app) return null;
      var questions = app._extractQuestions(null);
      console.log('[Omitone] scanned questions:', questions.length, questions);
      emitRuntimeLog('info', 'quiz scan (manual)', {
        count: questions.length,
        types: questions.map(function (q) { return q.type; })
      });
      return questions;
    },
    /**
     * 弹窗题诊断。视频里弹出的题"AI 扫描了但从不填空"时，在页面控制台执行
     * `xxtAI.diagnosePopup()`：它会把弹窗的真实结构、抠到的选项、推断出的字母
     * 以及放弃计数一起打出来，据此就能判断是结构不认识还是选项匹配不上。
     */
    diagnosePopup: function () {
      if (!app) return null;
      var node = null;
      try { node = app._checkPopupQuiz(); } catch (e) { node = null; }
      var report = {
        found: !!node,
        blocked: !!(app._popupQuizBlockedUntil && Date.now() < app._popupQuizBlockedUntil),
        attempts: app._popupQuizAttempts,
        maxAttempts: app._getPopupQuizMaxAttempts(),
        // 站点自己此刻判成了什么 —— 批次 74 留的那句「下次现场真撞上，用 xxtAI 读一遍
        // _popupQuizSiteVerdict 对个账」就是给这一格用的：现场不用等下一条日志，手动调一次就分得开
        // "平台真判错"与"我们的已拒名单漂了"。
        verdict: node ? (app._popupQuizSiteVerdict(node) || 'unknown') : '',
        banned: (app._popupQuizWrongAnswers || []).slice(0, 8),
        // 批次 77：这一格的名单是**只算这一道题**(1)，还是题干读不到、与同选项的题共用一份(0)。
        // ⚠️ 与日志那几格同一个来源：读 `_popupQuizScopedFlag`（名单实际落在哪把尺上）。
        scoped: node ? app._popupQuizScopedFlag(app._popupQuizStem(node, app._getOptionItems(node))) : 0,
        // 账本上"哪一道拉黑了哪些字母" —— 现场一眼看出是不是跨题串台：
        // 一道题一格（键尾带 |s|题干）= 收窄生效；只有一格粗键 = 同选项的题在共用名单。
        // ⚠️ 字段名里**不许出现 `key` 这个词**（批次 79-C）：`tools/field-logs.js` 的
        //    `SENSITIVE_KEY` 按**字段名**屏蔽，为的是别把 API Key 打到日志里；
        //    上一版这两格叫 `rejectedKeys` / `siteRightKeys`，于是现场读回来全是「(已屏蔽)」——
        //    最该拿去对账的两格恰好看不见，而屏蔽本身是对的（改名字，不改屏蔽词表）。
        rejectedBans: (function () {
          var r = (app._popupQuizSpend && app._popupQuizSpend.rejected) || {};
          return Object.keys(r).slice(0, 8).map(function (k) {
            return '…' + String(k).slice(-46) + '=' + String(r[k] || '').slice(0, 8);
          });
        })(),
        // 批次 78：**站点自己回包判对过**的那些字母（`siteRight` 那本账上真实存在的格子）。
        // 现场拿它与上面 `banned` 对照就能一眼定死：同一格同一个字母既判对又被拉黑 = 闸坏了。
        // 名字同样避开屏蔽词（见上面 `rejectedBans` 那段）。
        siteRightRows: (function () {
          var r = (app._popupQuizSpend && app._popupQuizSpend.siteRight) || {};
          return Object.keys(r).slice(0, 8).map(function (k) {
            var rec = r[k] || {};
            return '…' + String(k).slice(-46) + '=' + String(rec.letter || '') +
              '(uses=' + (Number(rec.uses) || 0) + ',eid=' + String(rec.eid || '') + ')';
          });
        })(),
        // 眼前这一道（按批次 77 那把尺算出来的键）平台判对过的字母；'' = 账上没这一格。
        // ⚠️ 读的是 `_popupQuizSiteRightPeek`（纯读）—— 诊断不许把额度用掉。
        siteRight: node ? app._popupQuizSiteRightPeek(
          app._popupQuizRejectKey(app._popupQuizFingerprint(node),
            app._popupQuizStem(node, app._getOptionItems(node)))) : '',
        popup: node ? app._describePopupQuiz(node) : null
      };
      console.log('[Omitone] popup quiz diagnose:', report);
      emitRuntimeLog('info', 'popup quiz diagnose (manual)', report);
      return report;
    },
    /**
     * 查看/清除"做不完的任务点"名单。
     * 老师把任务点设成防拖拽或不可翻页时，插件连续几次做不完就会记入这个名单、
     * 24 小时内不再尝试。想让它再试一次就调 clearTaskGiveUp()。
     */
    taskGiveUpList: function () {
      if (!app) return null;
      var list = app._taskGiveUpList();
      console.log('[Omitone] task give-up list:', list);
      return list;
    },
    clearTaskGiveUp: function () {
      if (!app) return null;
      app._clearTaskGiveUp();
      emitRuntimeLog('info', 'task give-up list cleared (manual)', {});
      console.log('[Omitone] task give-up list cleared');
      return true;
    },
    /**
     * 只读探针 —— 排查「明明没做完却说已完成」「这一节的第二个不做」时，
     * 一次把插件**眼里**的这一节打出来：任务点分类、平台附件账本、完成判定、
     * 抠题结果、延时窗口状态。
     *
     * ⚠️ 这里调的每个方法都必须只读：不许点下一节、不许交卷、不许发 AI 请求、
     * 不许复位任何答题状态（尤其别调 `_isQuizLearningPending`，它会复位答题状态）。
     * 判据本身一个字不改 —— 探针只是把同一套判据的输入输出摊开给人看。
     */
    probe: function () {
      if (!app) return null;
      var out = { at: new Date().toISOString(), href: String(location.href || '').slice(0, 110) };
      // 这一页跑的是哪一版 page.js —— 现场实测同一台浏览器三个标签页可以是三个指纹，
      // 而「说了刷完了却一句 picked 都没有」多半就是那一页还是旧的那一份（要 F5，不是判据坏了）。
      safe('rev', function () { return app._codeRev(); });
      function safe(name, fn) {
        try { out[name] = fn(); } catch (e) {
          out[name] = 'ERR:' + (e && e.name ? e.name : '?') + ' ' + String((e && e.message) || e || '').slice(0, 50);
        }
      }
      safe('completion', function () {
        var s = app._getVisibleTaskCompletionState();
        return { hasTasks: !!s.hasTasks, allFinished: !!s.allFinished };
      });
      safe('tasks', function () {
        return app._collectVisibleTaskFrames().map(function (t) {
          return {
            type: t.type, finished: !!t.finished, marker: !!t.hasTaskMarker,
            src: String(t.src || '').slice(0, 56),
            wrap: String((t.wrap && t.wrap.className) || '').slice(0, 40),
            doc: t.doc ? 'ok' : 'null'
          };
        });
      });
      safe('attachments', function () {
        return app._getChaoxingAttachments().map(function (a) {
          var p = (a && a.property) || {};
          return {
            jobid: String(a.jobid || '').slice(0, 24), module: String(p.module || ''),
            job: String(a.job), isPassed: String(p.isPassed),
            title: String(p.title || p.name || '').slice(0, 22)
          };
        });
      });
      safe('progressKey', function () { return String(app._studyProgressKey() || ''); });
      safe('retryWindow', function () {
        return {
          leftMs: Math.max(0, (Number(app._quizParseRetryUntil) || 0) - Date.now()),
          scope: String(app._quizParseRetryScope || '')
        };
      });
      safe('sig', function () {
        var s = app._quizScanRetrySignal(null);
        return s ? { qTotal: s.qTotal, answer: s.answer, containers: s.containers, docs: s.docs, drop: s.drop } : null;
      });
      safe('questions', function () {
        var qs = app._extractQuestions(null) || [];
        var types = {};
        qs.forEach(function (q) { types[q.type] = (types[q.type] || 0) + 1; });
        return { n: qs.length, types: types, first: qs.length ? String(qs[0].title || '').slice(0, 28) : '' };
      });
      console.log('[Omitone] probe:', out);
      return out;
    }
  };
})();



