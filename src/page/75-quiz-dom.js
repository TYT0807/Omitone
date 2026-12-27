/* ==========================================================================
 * Omitone page.js 片段 13/15 —— 抠题 / 填答 / 提交确认
 * 来源：原 page.js 中散布的 39 处属性（按域重组，原行号已不适用）
 *
 * ⚠️ 本文件不是独立的 JS —— 它是 page.js 的一段切片，单独看必然语法错误。
 *    根目录的 page.js 由 tools/concat-page.js 按文件名排序拼接而成（npm run concat）。
 *    改这个域请改本文件，然后跑 npm run concat；直接改根目录 page.js 会被覆盖。
 *
 * **`_questionSelectors` 是选择器真源**（它在 10-config-state.js —— 所有非方法属性都在那儿）
 * 从 DOM 里抠题干与选项、判定题型
 * 单选 / 多选 / 判断 / 填空的填答实现
 * 提交按钮与站点确认弹窗（#workpop / #popok）的处理
 *
 * 本段的方法（66 个）：
 *   _collectQuestionContainers、_cleanQuestionTitle、_parseQuestionElement、
 *   _detectQuestionType、_getOptionItems、_getOptionsFromAncestor、_pairOptionControls、_textWithLatex、_latexToReadableText、_humanizeQuizAnswerText、_isReadableQuizTextAnswer、_extractOptionText、
 *   _normalizeAnswerValue、_normalizeJudgeAnswerValue、_isJudgeOptionMatch、
 *   _fillAnswers、_inferOptionLetter、_matchOptionItem、_clickOptionItem、
 *   _isChoiceValueSelected、_choiceInputTypeFor、_getMultiChoiceMinSelections、
 *   _expandMultiChoiceLetters、_normalizeChoiceAnswerValues、_applyChoiceAnswer、
 *   _fillChoice、_clearMultiChoiceSelection、_fillMultiChoice、_fillText、
 *   _splitFillAnswerParts、_noteFillSplitMismatch、
 *   _fillTextarea、_resolveQuizAnswerDocument、_docHasQuizPaperShape、_findQuizPaperDocumentBelow、_readRichEditorValue、
 *   _isAnswerTextControl、_answerToHtml、_writeAnswerText、_collectAnswerEditableNodes、
 *   _readVisibleAnswerText、_logMissingAnswerBox、_hasVisibleChoiceSelection、_countVisibleChoiceSelections、
 *   _logMissingChoiceSelection、
 *   _getQuizQuestionFilledValue、
 *   _isQuizQuestionFilled、_isQuizQuestionFilledWithKnownWrong、
 *   _clearKnownWrongFilledQuizAnswers、_areQuizAnswersFilled、_findButtonByText、
 *   _resolveQuizSubmitDocument、_shouldAutoSubmitQuiz、_whyAutoSubmitBlocked、_quizReviewWindowLive、_quizPartialAllowsSubmit、_auditQuizFillBeforeSubmit、
 *   _maybeSubmitQuiz、
 *   _isSubmitConfirmDialog、_findDialogButtonByText、_checkSubmitConfirmDialog、
 *   _findWorkVerifyWindow、_noteQuizSubmitAlert、_dismissQuizSubmitAlerts、_solveWorkVerifyCaptcha、
 *   _handleSubmitConfirmDialog
 * ========================================================================== */
// @omitone-part-header-end

    _collectQuestionContainers: function (doc) {
      if (!doc || !doc.querySelectorAll) return [];
      var selectors = this._questionSelectors;
      // 学习通改版应急通道：storage config 里的 questionSelectorOverrides 追加在真源
      // **末尾**逐个尝试 —— 内置清单优先命中，改版新类名兜底。只影响抠题收集与诊断，
      // 不影响检测并集（检测还有 URL/任务点佐证那条路）。校验已在 runtime-policy 做过，这里再防一层。
      var overrides = this.configs && this.configs.questionSelectorOverrides;
      if (Array.isArray(overrides) && overrides.length) {
        for (var ov = 0; ov < overrides.length; ov++) {
          if (typeof overrides[ov] === 'string' && overrides[ov]) selectors = selectors.concat([overrides[ov]]);
        }
      }

      for (var i = 0; i < selectors.length; i++) {
        var found;
        try {
          found = doc.querySelectorAll(selectors[i]);
        } catch (e) {
          continue;
        }
        if (!found || !found.length) continue;

        var candidates = Array.from(found).filter(function (node) {
          return visible(node) || textOf(node).length > 0;
        });
        if (!candidates.length) continue; // 抢占成功但全是空壳 → 继续试下一个选择器

        // 去掉互相嵌套的重复项：若某候选的祖先也是候选，只保留最外层。
        // （原来的实现用 `item.querySelector('.questionLi, .TiMu')` 判断，会误杀
        //   "外层容器内确实包含题目子节点" 的合法结构，这里改为按候选集合自身判断。）
        var set = new Set(candidates);
        var unique = candidates.filter(function (item) {
          if (!item || !item.closest) return true;
          var parent = item.parentElement;
          while (parent) {
            if (set.has(parent)) return false; // 有祖先也是候选 → 交给祖先
            parent = parent.parentElement;
          }
          return true;
        });

        // 现场（2026-11-26 作业作答页）：外层是一个 `#fanyaMarking.TiMu` 页面壳，
        // 里面装着 22 个题单元。若把它当成一道题，整卷只会抠出 1 题 0 选项，
        // 后面所有题都不会被看见。**壳不是题**：它里面还有多于一个题单元时让给后面的选择器。
        var unitSel = String(this._questionUnitSelector || '');
        if (unitSel) {
          unique = unique.filter(function (item) {
            try {
              if (item.matches && item.matches(unitSel)) return true;
              return item.querySelectorAll(unitSel).length <= 1;
            } catch (eNested) { return true; }
          });
        }

        if (unique.length) return unique;
      }
      return [];
    },


    /**
     * 清洗题干文本：去掉题号、题型前缀等噪声。
     *
     * 学习通把题号单独放在 `.fontLabel` 之类的元素里（内容就是 "1."），
     * 把题型写成 `【单选题】` 前缀。这两段对模型都是冗余信息 ——
     * 题号由提示词里的序号给出，题型由题型代号（s/m/j/f/t）给出。
     */
    _cleanQuestionTitle: function (text) {
      return String(text || '')
        .replace(/^\d+[.、．)）\s]+/, '')
        .replace(/^【[^】]*】\s*/, '')
        .replace(/^(单选题|多选题|多项选择题|不定项选择题|判断题|填空题|简答题|问答题|论述题)\s*[.、．:：]?\s*/, '')
        .trim();
    },


    _parseQuestionElement: function (el, index) {
      if (!el) return null;

      var title = '';
      var items = this._getOptionItems(el);
      var isAssignmentQuestion = !!(el.getAttribute && el.getAttribute('typename'));
      // 真源 `_questionTitleSelectors`（在 10-config-state.js）：按优先级试，
      // 候选清洗后长度 ≥ 4 才算数 —— 属性选择器大小写敏感的教训记录在真源处
      var titleSelectors = this._questionTitleSelectors;
      for (var i = 0; i < titleSelectors.length; i++) {
        var titleEl = el.querySelector(titleSelectors[i]);
        if (!titleEl) continue;

        var candidate = this._cleanQuestionTitle(this._textWithLatex(titleEl));
        // 关键：`.fontLabel` 常常只装了题号（"1."），剥掉序号后就是空串。
        // 旧实现拿到第一个命中的选择器就 break，于是题干最终是空的 ——
        // 模型只看到选项、看不到问题，只能瞎猜。所以这里要求候选足够长，
        // 不合格就继续试下一个选择器。
        if (candidate.length >= 4) {
          // 作业页会把题干拆成多个连续 `.workTextWrap`：标题块常常只有「6. 设」，
          // 真正的 A/B/P1/P2 在后面的兄弟块里。只取标题块会让模型看见半道题，
          // 后续块又被 `.answerBg` 误当选项，整题选项错位。
          if (isAssignmentQuestion && el.matches && this._questionUnitSelector && el.matches(this._questionUnitSelector) &&
              titleEl.classList && titleEl.classList.contains('workTextWrap')) {
            var parts = [candidate];
            var stemNode = titleEl.nextElementSibling;
            var stemGuard = 0;
            while (stemNode && stemGuard++ < 12) {
              if (items.indexOf(stemNode) !== -1) break;
              if (stemNode.classList && stemNode.classList.contains('workTextWrap')) {
                var extra = this._textWithLatex(stemNode, items);
                if (extra) parts.push(extra);
              }
              stemNode = stemNode.nextElementSibling;
            }
            candidate = this._cleanQuestionTitle(parts.join(' '));
          }
          title = candidate;
          break;
        }
      }
      if (!title) {
        // 所有选择器都不合格时退回整块容器文本。容器里混着选项，
        // 所以先在第一个选项标记处截断，避免把 A/B/C/D 抄进题干。
        var raw = this._textWithLatex(el).slice(0, 400);
        var firstOption = raw.search(/(?:^|\s)[A-F][.、．)）]\s/);
        if (firstOption > 0) raw = raw.slice(0, firstOption);
        title = this._cleanQuestionTitle(raw);
      }

      var options = [];
      for (var j = 0; j < items.length; j++) {
        var optionText = this._extractOptionText(items[j]);
        if (optionText && options.indexOf(optionText) === -1) options.push(optionText);
      }

      if (options.length < 2) {
        // 注意 textOf() 已经把换行压成了空格，所以旧写法 `/[A-F][.、．\s]+[^\n]+/g`
        // 里的 `[^\n]+` 会从第一个选项标记一路吞到字符串末尾 —— 结果是只匹配到一次，
        // 把 A~D 全部塞进同一个"选项"里。改为先定位所有选项标记，再按标记区间切分。
        var rawText = this._textWithLatex(el);
        var marks = [];
        var marker = /[A-F][.、．)）]\s*/g;
        var hit;
        while ((hit = marker.exec(rawText))) {
          marks.push({ end: marker.lastIndex, index: hit.index });
        }
        for (var k = 0; k < marks.length; k++) {
          var stop = k + 1 < marks.length ? marks[k + 1].index : rawText.length;
          var cleaned = rawText.slice(marks[k].end, stop).trim();
          if (cleaned && options.indexOf(cleaned) === -1) options.push(cleaned);
        }
      }

      if (isAssignmentQuestion && items.length === 4) {
        var optionTexts = items.map(function (node) { return this._extractOptionText(node); }, this);
        var splitAt = optionTexts[1].search(/(?:^|\s|。)A\.\s/);
        if (splitAt > 0 && /则有/.test(optionTexts[1]) && /B\.\s/.test(optionTexts[1])) {
          var stemTail = optionTexts[1].slice(0, splitAt).trim();
          var choiceTail = optionTexts[1].slice(splitAt).trim();
          var aMatch = choiceTail.match(/A\.\s*([\s\S]*?)\s*B\.\s*/);
          var bMatch = choiceTail.match(/B\.\s*([\s\S]*)$/);
          if (aMatch && bMatch) {
            title = this._cleanQuestionTitle(title + ' A ' + optionTexts[0] + ' B ' + stemTail);
            options = [aMatch[1].trim(), bMatch[1].trim(), optionTexts[2], optionTexts[3]]
              .filter(function (text) { return !!text; });
          }
        }
      }

      if (!title && !options.length) return null;
      // 乱码标记：题干或任一选项的 PUA 密文字符占比过高（映射表缺字形时会出现，
      // 解密扫描完成后类名已被摘掉、只能从文本本身判断）。_handleQuiz 据此拦下整卷。
      var garbled = this._quizTextGarbledRatio(title) >= 0.3;
      if (!garbled) {
        for (var g = 0; g < options.length; g++) {
          if (this._quizTextGarbledRatio(options[g]) >= 0.3) { garbled = true; break; }
        }
      }
      return {
        index: index,
        type: this._detectQuestionType(el),
        title: title,
        options: options,
        garbled: garbled,
        _element: el
      };
    },


    _detectQuestionType: function (el) {
      var text = textOf(el);
      var typeName = String(el.getAttribute('typename') || el.getAttribute('typeName') || '').trim();
      if (!typeName) {
        var chapterTypeEl = el.querySelector('.newZy_TItle');
        if (chapterTypeEl) typeName = textOf(chapterTypeEl);
      }
      var radios = el.querySelectorAll('input[type="radio"], [role="radio"]');
      var checkboxes = el.querySelectorAll('input[type="checkbox"], [role="checkbox"]');
      var textInputs = el.querySelectorAll('input[type="text"], input:not([type])');
      var textareas = el.querySelectorAll('textarea');
      var richEditors = el.querySelectorAll('iframe');

      if (/多选|多项|不定项|多重/.test(typeName)) return 'multiple';
      if (typeName.indexOf('判断') !== -1) return 'judge';
      if (typeName.indexOf('填空') !== -1) return 'fill';
      if (/简答|问答|论述|名词解释|计算|分析|作文|证明/.test(typeName)) return 'short';

      // 平台自己写在 `#answertype{qid}` 里的那个号，比**任何**形状推断都硬 ——
      // 它是站点真正提交给判分器的字段（`_logSubmitPayload` 抄的就是这一枚），而
      // `checkboxes.length >= 2` 只看页面上有没有方框：站点把单选题画成方框时，
      // 形状那一族会把它判成多选，于是模型回 3 个字母就被「摊平重切」全勾上（批次 277 / 队列 #82，
      // 现场 `llm flat answers resegmented {"expected":1,"received":3}`，卷面却写着「一. 单选题（共1题）」）。
      // ⚠️ 只在平台真写了数字时才用它说话；空值/非数字一律往下走形状判据 ——
      //    把「没声明」读成「声明是单选」就是替平台伪造题型（§2 #12）。
      var declaredType = '';
      try {
        declaredType = this._getDeclaredQuizType(el, this._getQuestionIdFromElement(el)) || '';
      } catch (eDeclared) { declaredType = ''; }
      if (declaredType) return declaredType;

      if (checkboxes.length >= 2) return 'multiple';
      if (textInputs.length >= 1 && !radios.length && !checkboxes.length) return 'fill';
      if ((textareas.length >= 1 || richEditors.length >= 1) && !radios.length && !checkboxes.length) return 'short';
      if (radios.length === 2 && /判断|对错|正确|错误|是|否/.test(text)) return 'judge';
      if (radios.length >= 2) return 'single';
      if (/多选|多项|不定项/.test(text)) return 'multiple';
      if (text.indexOf('判断') !== -1 || text.indexOf('对错') !== -1) return 'judge';
      if (text.indexOf('填空') !== -1) return 'fill';
      if (/简答|问答|论述|名词解释/.test(text)) return 'short';
      // 老引擎把题型挂在选项 li[qtype] 上（现场：li.before-after[qid][qtype]）。
      // 其余信号都没有时才用它 —— 顺序不抢前面那几道判据（§2 #5）。
      try {
        var typedOpt = el.querySelector ? el.querySelector('[qtype]') : null;
        var qtValue = typedOpt ? String(typedOpt.getAttribute('qtype') || '').trim() : '';
        if (qtValue) return this._mapQuizTypeValue(qtValue);
      } catch (eQt) {}
      // 「什么信号都没有」不等于单选：容器里既没有可作答控件、也认不出任何选项时，
      // 按单选去点只会瞎猜（批次 222）。这一格单独交 unknown，由 `_handleQuiz` 停下并留话。
      var hasAnyControl = (radios.length + checkboxes.length + textInputs.length + textareas.length + richEditors.length) > 0;
      var optionCount = 0;
      try { optionCount = this._getOptionItems(el).length; } catch (eOpt) {}
      if (!hasAnyControl && !optionCount) return 'unknown';
      return 'single';
    },


    _getOptionItems: function (el) {
      if (!el || !el.querySelectorAll) return [];

      // 学习通的选项容器（两套命名，对照 cxmooc-tools 的 question.ts 校正）：
      //   课程页：   .Zy_ulTop > li.clearfix / .Zy_ulBottom > li / .Zy_ulTk > li
      //   作业考试： .Cy_ulTop li / .Cy_ulBottom li / .Cy_ulTk li
      //
      // ⚠️ 顺序上 <li> 必须排在 <label> 之前：
      // _clickOptionItem 要从**选项元素自身**读 qid（`item.getAttribute('qid')`）
      // 才能写隐藏答案域 #answer{qid}。学习通把 qid 挂在 <li> 上而不是内层 <label> 上，
      // 一旦返回 label，qid 取不到 → 隐藏域永远为空 →
      // _areQuizAnswersFilled 判定"未填写" → 答案填了也永远不提交。
      // 真源 `_optionListSelectors`（在 10-config-state.js）：Zy_/Cy_ 两族 + 兜底，顺序有含义
      var listSelectors = this._optionListSelectors;
      for (var i = 0; i < listSelectors.length; i++) {
        var found;
        var selector = listSelectors[i];
        try { found = Array.from(el.querySelectorAll(selector)); } catch (e) { continue; }
        if (selector === '.answerBg') {
          found = found.filter(function (node) {
            var own = node.hasAttribute('qid') || node.querySelector('input[type="radio"], input[type="checkbox"], .num_option');
            if (!own) return false;
            return !Array.from(node.querySelectorAll('.answerBg')).some(function (inner) {
              return inner !== node && (inner.hasAttribute('qid') || inner.querySelector('input[type="radio"], input[type="checkbox"], .num_option'));
            });
          });
        }
        var usable = found.filter(function (node) { return textOf(node).length > 0; });
        if (usable.length) return this._pairOptionControls(el, usable);
      }

      var labels = Array.from(el.querySelectorAll('label')).filter(function (n) { return textOf(n).length > 0; });
      if (labels.length) return labels;

      // 视频内嵌弹题 / 非学习通原生结构：选项就是普通 <li> 或 .xxx-option，
      // 既没有 qid 也没有 .num_option 徽标（字母只能从文本前缀或 input value 推）。
      // 走到这里说明上面的专用选择器全没命中，此时返回 [] 会让"扫到了题却抠不出选项"，
      // AI 拿到一道没有选项的题，答了也无处可填 —— 必须继续往下捞。
      // 只取最内层节点：否则整个选项容器会被当成一个选项。
      var looseSelectors = ['[class*="option"]', '[class*="choice"]', 'li'];
      for (var k = 0; k < looseSelectors.length; k++) {
        var loose = [];
        try { loose = Array.from(el.querySelectorAll(looseSelectors[k])); } catch (e) { continue; }
        var leaf = loose.filter(function (node) {
          if (textOf(node).length === 0) return false;
          return !node.querySelector('li, [class*="option"], [class*="choice"]');
        });
        if (leaf.length) return leaf;
      }

      var roles = Array.from(el.querySelectorAll('[role="radio"], [role="checkbox"]'));
      if (roles.length) return roles;

      // 容器认错时的补偿：只抓到题干那块、选项在兄弟节点里（见 _getOptionsFromAncestor）
      var widened = this._getOptionsFromAncestor(el);
      if (widened.length) return widened;

      return [];
    },


    /**
     * 「题干抠对了、选项却在兄弟节点里」的补偿。
     *
     * 现场（2026-11-10 14:00 日志）：一道单选题反复重问，
     * 每次都是 `single choice matched nothing, fallback picked {"clicked":0}`，
     * 接着 `quiz round skipped: no progress` 把整卷钉死（一题都填不上，永不提交）。
     * 成因是题目容器被认成了**只装题干的那一块**，选项在它的同级 ——
     * 在 `el` 内部当然一个都找不到。
     *
     * 最多向上找**两层**（先 parentElement，不行再它的 parentElement），
     * 且必须同时满足三条，否则宁可返回空：
     *   ① 那一层里只有这一道题 —— 多了就会把别的题的选项捞进来，点错题比不答更糟
     *      （按"不被其它命中节点包含"去重后再数，嵌套命中不算多题）
     *   ② 捞出来 2~8 个 —— 少于 2 不成题；多于 8 基本是把整页都算进来了
     *   ③ 每个候选都有文本、且不再包含更内层的候选项（只取最内层）
     */
    _getOptionsFromAncestor: function (el) {
      var parent = el && el.parentElement;
      if (!parent || !parent.querySelectorAll || !this._questionSelectors) return [];
      // 填空/简答本来就没有选项 —— 向上捞只会捞到页面上的列表，把题干喂脏。
      try {
        if (el.querySelector && el.querySelector('input[type="text"], input:not([type]), textarea')) return [];
      } catch (eIn) { return []; }

      // 先试最近一层，不行再往上一层：题干与选项常被同一层包裹，
      // 单看 parentElement 有时会漏掉整个容器。
      var scopes = [parent, parent.parentElement];
      for (var s = 0; s < scopes.length; s++) {
        var scope = scopes[s];
        if (!scope || !scope.querySelectorAll) continue;

        // 只统计"不被其它命中节点包含"的那些 —— 选择器本身会在一道题内部嵌套命中
        // （.TiMu 里还有 .question-content / div[class*="question"]），
        // 直接 count 会把单题页数成 2+，于是这条补偿在真实页面从来没生效过。
        var raw = [];
        try { raw = Array.from(scope.querySelectorAll(this._questionSelectors.join(','))); } catch (eQ) { continue; }
        var outer = raw.filter(function (node) {
          return !raw.some(function (other) { return other !== node && other.contains && other.contains(node); });
        });
        if (outer.length > 1) continue;

        var out = [];
        try {
          var loose = Array.from(scope.querySelectorAll('li, label, [class*="option"], [class*="choice"]'));
          out = loose.filter(function (node) {
            if (node === el) return false;
            if (el.contains && el.contains(node)) return false;
            if (textOf(node).length === 0) return false;
            return !node.querySelector('li, [class*="option"], [class*="choice"]');
          });
        } catch (eL) { return []; }
        if (out.length < 2 || out.length > 8) continue;
        return out;
      }
      return [];
    },


    /**
     * 作业/考试页「文本与控件分离」的补偿。
     *
     * 结构上：选项**文本**在 `.Cy_ulTop` 的 li 里，可点的 **input 在 `.Cy_ulBottom` 的 li**，
     * 是**两个分开的 ul**。而 `_clickOptionItem` 靠 `item.querySelector('input')` 找控件，
     * 拿到文本那一列时 input 恒为 null —— 一下都没点到，站点一个答案都收不到。
     * 表现是"题抠对了、日志也打了 clicked option，但一道都没答上"，然后空转。
     *
     * 参考实现（cxmooc-tools 的 `cxExamSelectQuestion`）干脆把 input 直接当选项节点、
     * 文本另按位置取。这里不动整体结构，只把控件**按索引**配对挂到文本节点上：
     * 文本 / qid / 徽标继续从文本节点读，点击时改用配到的 input。
     *
     * 只在「本列一个控件都没有」且「另一列数量刚好对得上」时才配 ——
     * 对不上宁可不配，免得错位把答案点到别的选项上（那比不答更糟）。
     */
    _pairOptionControls: function (el, items) {
      if (!el || !items || !items.length) return items;

      for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].querySelector && items[i].querySelector('input')) return items;
      }

      var controls = [];
      try {
        controls = Array.from(el.querySelectorAll('li')).filter(function (n) {
          return n.querySelector && n.querySelector('input[type="radio"], input[type="checkbox"]');
        });
      } catch (e) { return items; }
      if (controls.length !== items.length) return items;

      for (var k = 0; k < items.length; k++) {
        if (!items[k]) continue;
        try {
          items[k]._optionInput = controls[k].querySelector('input[type="radio"], input[type="checkbox"]');
        } catch (e2) {}
      }
      return items;
    },


    /**
     * 把一块 DOM 读成文字，并把公式图片还原成 LaTeX（批次 227）。
     *
     * 现场（2026-11-26 作业作答页，线性代数）：题干与四个选项全是
     * `<img class="ans-latex-moudle" data="%22...%22">`，`textOf` 读到的是空串 ——
     * 单选四个选项全被判成空，整卷永远填不满。`data` 属性里就是站点自己存的 LaTeX
     * （URL 编码的 JSON 字符串），直接还原成文字交给模型，比发图更便宜也更准。
     */
    _textWithLatex: function (el, skipNodes) {
      if (!el) return '';
      var out = '';
      function skipped(node) {
        if (!skipNodes || !skipNodes.length || node.nodeType !== 1) return false;
        for (var i = 0; i < skipNodes.length; i++) {
          var skip = skipNodes[i];
          if (!skip) continue;
          if (node === skip || (skip.contains && skip.contains(node))) return true;
        }
        return false;
      }
      function imgLatex(img) {
        var raw = '';
        try { raw = String(img.getAttribute('data') || ''); } catch (e) { raw = ''; }
        if (!raw) return '[图片]';
        try {
          var dec = decodeURIComponent(raw);
          try {
            var value = JSON.parse(dec);
            return String(value == null ? '' : value);
          } catch (eJson) {
            return dec;
          }
        } catch (eDecode) {
          return raw;
        }
      }
      function walk(node) {
        if (!node) return;
        if (skipped(node)) return;
        if (node.nodeType === 3) { out += node.nodeValue || ''; return; }
        if (node.nodeType !== 1) return;
        var tag = String(node.tagName || '').toUpperCase();
        if (tag === 'SCRIPT' || tag === 'STYLE') return;
        if (tag === 'IMG') {
          var cls = String(node.className || '');
          out += cls.indexOf('ans-latex-moudle') !== -1 ? ' ' + imgLatex(node) + ' ' : ' [图片] ';
          return;
        }
        for (var i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
      }
      walk(el);
      return out.replace(/\s+/g, ' ').trim();
    },

    _extractOptionText: function (node) {
      if (!node) return '';
      var text = '';

      if (node.querySelector) {
        var chapterAnswer = node.querySelector('.fl.after');
        if (chapterAnswer) text = this._textWithLatex(chapterAnswer);
        var answer = node.querySelector('.answer_p');
        if (answer) text = this._textWithLatex(answer);
        // 作业/考试页的选项文本包在 <a> 里（cxmooc-tools 用 `a.fl, a` 取）
        if (!text) {
          var link = node.querySelector('a.fl, a');
          if (link) text = this._textWithLatex(link);
        }
      }
      if (!text) {
        text = String((node.getAttribute && node.getAttribute('aria-label')) || this._textWithLatex(node) || '');
      }

      // 注意：这里原本写作 /^(选择|閫夐」)\s*/ —— 第二个分支是 "选项" 的 GBK 乱码残留
      // （UTF-8 字节被按 GBK 解码的结果），导致以"选项"开头的选项文本永远不会被剥掉前缀。
      text = text.replace(/^(选择|选项)\s*/, '');
      text = text.replace(/^[A-F][.、．\s]+/, '');
      text = text.replace(/(选择|选项)$/, '');
      return text.trim();
    },


    _normalizeAnswerValue: function (answer) {
      if (answer && typeof answer === 'object' && answer.answer !== undefined) return answer.answer;
      if (answer && typeof answer === 'object' && answer.text !== undefined) return answer.text;
      return answer;
    },


    _normalizeJudgeAnswerValue: function (answer) {
      var raw = String(this._normalizeAnswerValue(answer) || '').trim();
      if (!raw) return '';
      var compact = raw.replace(/\s+/g, '').toLowerCase();
      if (/^(true|yes|y|1|正确|對|对|是|答案[:：]?正确|答案[:：]?对|答案[:：]?是)/i.test(compact)) return 'true';
      if (/^(false|no|n|0|错误|錯|错|否|不正确|答案[:：]?错误|答案[:：]?错|答案[:：]?否)/i.test(compact)) return 'false';
      if (/^a$/i.test(compact)) return 'a';
      if (/^b$/i.test(compact)) return 'b';
      return '';
    },


    _isJudgeOptionMatch: function (item, answer, optionText, dataValue, letterValue) {
      var normalized = this._normalizeJudgeAnswerValue(answer);
      if (!normalized) return false;

      var data = String(dataValue || '').trim().toLowerCase();
      var letter = String(letterValue || '').trim().toLowerCase();
      var text = String(optionText || '').replace(/\s+/g, '').toLowerCase();

      if (normalized === 'a' || normalized === 'b') {
        return letter === normalized || data === normalized;
      }

      var optionBool = '';
      if (/^(true|1|yes|y)$/.test(data) || /^(正确|對|对|是)$/.test(text)) optionBool = 'true';
      if (/^(false|0|no|n)$/.test(data) || /^(错误|錯|错|否|不正确)$/.test(text)) optionBool = 'false';
      return optionBool === normalized;
    },


    /**
     * 「这段文字能给人类看吗」—— 只拦明确的占位/真假/原始 LaTeX，不做主观判断。
     * true/false 只对判断题合法；证明/计算/填空里出现它，基本就是模型没理解题型。
     */
    /**
     * 把模型回的常见 LaTeX 转成人类一眼能读的写法（现场 2026-11-26：提示词说了不写 LaTeX，
     * 模型仍回 `\frac{a^{n+1}-b^{n+1}}{a-b}\quad(a\ne b)`；直接拒绝会让整卷永远填不满）。
     * 只处理常见结构；认不出的反斜杠命令保留命令名（不带反斜杠），最后由可读性闸决定收不收。
     */
    _latexToReadableText: function (answer) {
      var s = Array.isArray(answer) ? answer.join('|||') : String(answer == null ? '' : answer);
      if (!s) return '';
      function readGroup(text, start) {
        if (text.charAt(start) !== '{') return null;
        var depth = 0;
        for (var i = start; i < text.length; i++) {
          var ch = text.charAt(i);
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) return { inner: text.slice(start + 1, i), raw: text.slice(start, i + 1) };
          }
        }
        return null;
      }
      function replaceFrac(text) {
        for (var guard = 0; guard < 40; guard++) {
          var at = text.indexOf('\\frac');
          if (at < 0) return text;
          var pos = at + 5;
          while (/\s/.test(text.charAt(pos))) pos++;
          var num = readGroup(text, pos);
          if (!num) return text;
          pos += num.raw.length;
          while (/\s/.test(text.charAt(pos))) pos++;
          var den = readGroup(text, pos);
          if (!den) return text;
          var replacement = '(' + replaceFrac(num.inner) + ')/(' + replaceFrac(den.inner) + ')';
          text = text.slice(0, at) + replacement + text.slice(pos + den.raw.length);
        }
        return text;
      }
      function replaceSqrt(text) {
        for (var guard = 0; guard < 40; guard++) {
          var at = text.indexOf('\\sqrt');
          if (at < 0) return text;
          var pos = at + 5;
          while (/\s/.test(text.charAt(pos))) pos++;
          var group = readGroup(text, pos);
          if (!group) return text;
          text = text.slice(0, at) + '√(' + group.inner + ')' + text.slice(pos + group.raw.length);
        }
        return text;
      }
      s = s.replace(/\\left|\\right/g, '');
      s = s.replace(/\\begin\{[^}]+\}/g, '[').replace(/\\end\{[^}]+\}/g, ']');
      s = s.replace(/&/g, ' ');
      s = s.replace(/\\sqrt\s*\[3\]\s*\{([^{}]*)\}/g, '∛($1)');
      s = s.replace(/\\sqrt\s*\[([^\]]+)\]\s*\{([^{}]*)\}/g, '√[$1]($2)');
      s = replaceFrac(s);
      s = replaceSqrt(s);
      var map = {
        prod: '∏', sum: '∑', int: '∫', infty: '∞', cdot: '·', times: '×', div: '÷', pm: '±',
        neq: '≠', ne: '≠', leq: '≤', le: '≤', geq: '≥', ge: '≥', approx: '≈',
        alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π',
        sigma: 'σ', phi: 'φ', omega: 'ω', to: '→', quad: ' ', qquad: ' ',
        mathrm: '', mathbf: '', text: '', operatorname: ''
      };
      // 矩阵换行是 `\\`；必须在逐命令替换之前吃掉，否则第二根反斜杠会被当成 `\c` 这类命令。
      s = s.replace(/\\\\/g, '; ');
      s = s.replace(/\\([a-zA-Z]+)/g, function (_, cmd) {
        return Object.prototype.hasOwnProperty.call(map, cmd) ? map[cmd] : cmd;
      });
      s = s.replace(/\\[,;:!\s]+/g, ' ');
      s = s.replace(/\^\{([^{}]*)\}/g, '^($1)');
      s = s.replace(/_\{([^{}]*)\}/g, '_($1)');
      s = s.replace(/[{}]/g, '');
      s = s.replace(/\s+/g, ' ').trim();
      return s;
    },

    _humanizeQuizAnswerText: function (answer) {
      var s = Array.isArray(answer) ? answer.join('|||') : String(answer == null ? '' : answer).trim();
      if (!s) return '';
      if (s.indexOf('|||') !== -1) return s;
      // 模型按批次内序号自报“第1题：/1. 答案：”，那不是答案内容，直接剥掉。
      var prefix = /^\s*(?:第\s*[0-9一二三四五六七八九十百]+\s*题|问题\s*[0-9]+|Q\s*[0-9]+|\d+\s*[.、．)）])\s*[:：、.]?\s*/i;
      for (var guard = 0; guard < 3 && prefix.test(s); guard++) s = s.replace(prefix, '');
      s = s.replace(/^\s*(?:答案|答)\s*[:：]\s*/, '');
      var sup = {
        '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
        '+': '⁺', '-': '⁻', 'n': 'ⁿ', 'i': 'ⁱ', 'k': 'ᵏ', 'm': 'ᵐ', 'T': 'ᵀ',
        'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ', 'd': 'ᵈ', 'e': 'ᵉ', 'f': 'ᶠ', 'g': 'ᵍ', 'h': 'ʰ',
        'j': 'ʲ', 'l': 'ˡ', 'o': 'ᵒ', 'p': 'ᵖ', 'r': 'ʳ', 's': 'ˢ', 't': 'ᵗ', 'u': 'ᵘ',
        'v': 'ᵛ', 'w': 'ʷ', 'x': 'ˣ', 'y': 'ʸ', 'z': 'ᶻ'
      };
      function toSup(t) {
        var out = '';
        for (var i = 0; i < t.length; i++) {
          var one = sup[t.charAt(i)];
          if (!one) return null;
          out += one;
        }
        return out;
      }
      // 把 `a^2` / `x^{n+1}` / `A^(-1)` 这类源码式幂写成上标符号；认不全就保留原文。
      s = s.replace(/\^\{([^{}]+)\}|\^\(([^()]+)\)|\^(-?\d+|[A-Za-z])(?![\w])/g, function (m, braced, paren, single) {
        var raw = braced || paren || single || '';
        var supText = toSup(raw);
        return supText == null ? m : supText;
      });
      // 现场模型常把整道证明/计算压成一行；按句号断开，并把“证明/计算/解”单独提成一行。
      s = s.replace(/^(证明|计算|解)\s*[:：]\s*/, '$1：\n');
      s = s.replace(/。\s*/g, '。\n');
      s = s.replace(/\s*(结论\s*[:：])/g, '\n$1');
      s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      return s;
    },

    _isReadableQuizTextAnswer: function (answer, type) {
      var s = String(Array.isArray(answer) ? answer.join('|||') : (answer == null ? '' : answer)).trim();
      if (!s) return false;
      if (/^(true|false|对|错|正确|错误|是|否|略|证明略|不会|暂无|无)$/i.test(s)) return false;
      // 填空题的合法答案可能就一个字符（0/1/x）；简答/计算题的数值答案也可能只有一位（0/1/…）。
      // 现场第 11、12 题正确答案都是 0，旧闸把它当空答案反复重问模型。
      var compact = s.replace(/\s+/g, '');
      var minLen = String(type || '') === 'fill' ? 1 : 2;
      if (compact.length < minLen && !(String(type || '') === 'short' && /^[0-9]$/.test(compact))) return false;
      // 原始 LaTeX 源码对用户是“乱码”；提示词已要求常用数学符号，这里兜底拦一次。
      if (/\\[a-zA-Z]+|\\[{}]/.test(s)) return false;
      return true;
    },

    _fillAnswers: function (answers, questions, preferredDoc) {
      var normalized = [];
      for (var i = 0; i < answers.length; i++) {
        var item = answers[i];
        if (item && typeof item === 'object' && item.answer !== undefined) {
          normalized.push({ index: item.index != null ? item.index : i, type: item.type, answer: item.answer });
        } else if (item && typeof item === 'object' && Array.isArray(item.answers)) {
          for (var j = 0; j < item.answers.length; j++) normalized.push(item.answers[j]);
        } else {
          normalized.push({ index: i, type: questions[i] ? questions[i].type : 'single', answer: this._normalizeAnswerValue(item) });
        }
      }

      var self = this;
      normalized.forEach(function (answerItem) {
        var question = questions[answerItem.index];
        if (!question || !question._element) return;

        var type = answerItem.type || question.type;
        if (self._wasQuizQuestionAnsweredThisRun(question) && self._getConfirmedCachedQuizAnswer(question, preferredDoc || null)) {
          emitRuntimeLog('info', 'skip llm answer for confirmed correct question', { index: answerItem.index });
          return;
        }
        var finalAnswer = self._avoidKnownWrongAnswer(answerItem.answer, type, question, preferredDoc || null);
        if (type === 'short' || type === 'fill') {
          finalAnswer = self._humanizeQuizAnswerText(finalAnswer);
        }
        console.log('[Omitone] fill question', answerItem.index, 'type', type, 'answer', finalAnswer);
        // 考试/测试里的简答、证明、计算与填空：模型回 true/略/不会 或原始 LaTeX 时，
        // 先尝试把常见 LaTeX 转成人类可读写法；转完仍不可读才留空按住（现场 2026-11-26）。
        if ((type === 'short' || type === 'fill') && !self._isRandomAnswerMode() && self._paperTierFromTitle() !== 'course') {
          var readableAnswer = self._latexToReadableText(finalAnswer);
          if (readableAnswer && readableAnswer !== String(finalAnswer == null ? '' : finalAnswer)) {
            emitRuntimeLog('info', 'quiz answer latex converted to readable text', {
              index: answerItem.index,
              from: String(finalAnswer || '').slice(0, 40),
              to: readableAnswer.slice(0, 60)
            });
            finalAnswer = readableAnswer;
          }
          if (self._paperTierFromTitle() === 'exam' && !self._isReadableQuizTextAnswer(finalAnswer, type)) {
            emitRuntimeLog('warn', 'quiz answer rejected: unreadable text answer', {
              index: answerItem.index,
              type: type,
              raw: String(finalAnswer == null ? '' : finalAnswer).slice(0, 40)
            });
            self._clearQuizQuestionAnswer(question);
            self._unmarkQuizQuestionAnsweredThisRun(question);
            return;
          }
        }
        if (finalAnswer === null || finalAnswer === undefined || String(finalAnswer).trim() === '') {
          // 「这一题模型给的是空答案」必须落进日志。它和「填上了但页面没写上」
          // 在用户眼里是同一个症状（答题框空着、卷子却交上去了），
          // 在日志里却是完全两回事 —— 原先这里静默 return，只能靠猜。
          emitRuntimeLog('warn', 'quiz answer empty, question left blank', {
            index: answerItem.index,
            type: type,
            raw: String(answerItem.answer == null ? '' : answerItem.answer).slice(0, 20)
          });
          self._clearQuizQuestionAnswer(question);
          self._unmarkQuizQuestionAnsweredThisRun(question);
          return;
        }
        // 文字题要知道**到底写进可见答题框了没有**：-1 = 选择题，不归这个计数管
        var visibleWrites = -1;
        if (type === 'single' || type === 'judge') self._fillChoice(question._element, finalAnswer, 'radio');
        else if (type === 'multiple') self._fillMultiChoice(question._element, finalAnswer);
        else if (type === 'fill') visibleWrites = self._fillText(question._element, finalAnswer);
        else if (type === 'short') visibleWrites = self._fillTextarea(question._element, finalAnswer);
        if (visibleWrites === 0) self._logMissingAnswerBox(question._element, type, finalAnswer);
        var questionDoc = question._element && question._element.ownerDocument ? question._element.ownerDocument : null;
        var filledValue = self._getQuizQuestionFilledValue(preferredDoc || questionDoc || null, question);
        if (filledValue) {
          self._markQuizQuestionAnsweredThisRun(question, 'llm', filledValue, type);
        }
        // 选择题那一侧的对称检查：**值写进去了 ≠ 页面上看得出选中**（与上面 `visibleWrites` 同一族）。
        // 现场（2026-11-10）就是这一格漏了 —— 单选一道都看不见选中，交卷前的审计却自证 ok。
        // 只报不改判定：把它升级成"没答上"会让整卷永远交不出去（批次 6 同一取舍）。
        if (filledValue && (type === 'single' || type === 'multiple' || type === 'judge')) {
          if (!self._hasVisibleChoiceSelection(question._element)) {
            self._logMissingChoiceSelection(question._element, filledValue);
          }
        }
      });
    },


    /**
     * 推断某个选项对应的字母（A/B/C…）。
     *
     * 学习通把字母放在 .num_option 徽标上，但**视频内嵌弹题没有这个徽标** ——
     * 字母只出现在 input 的 value 或选项文本前缀里。1.0.11 只认徽标，
     * 于是弹题场景下 letter 恒为空串，模型回答一个裸字母 "A" 时一个选项都匹配不上，
     * 表现为"AI 问了但从不填空"。这里按可靠度从高到低依次尝试。
     */
    _inferOptionLetter: function (item, index) {
      if (!item) return '';

      var badge = item.querySelector ? item.querySelector('.num_option, .num_option_dx') : null;
      if (badge) {
        var badgeRaw = String(badge.getAttribute('data') || textOf(badge) || '').trim();
        if (/^[A-F]$/i.test(badgeRaw)) return badgeRaw.toUpperCase();
      }

      var attrs = ['aria-label', 'data', 'data-answer', 'data-value', 'value'];
      for (var a = 0; a < attrs.length; a++) {
        var attr = String((item.getAttribute && item.getAttribute(attrs[a])) || '').trim();
        if (!attr) continue;
        if (/^[A-F]$/i.test(attr)) return attr.toUpperCase();
        var attrMatch = attr.match(/^([A-F])\s*[.、．)）:：]/i);
        if (attrMatch) return attrMatch[1].toUpperCase();
      }

      // <input type="radio" value="A"> —— 原生表单（含弹题）最常见的字母来源
      var input = item.querySelector ? item.querySelector('input') : null;
      if (input) {
        var inputValue = String(input.value || input.getAttribute('value') || '').trim();
        if (/^[A-F]$/i.test(inputValue)) return inputValue.toUpperCase();
        if (/^[A-F]\s*[.、．)）]/.test(inputValue)) return inputValue.charAt(0).toUpperCase();
      }

      // 文本前缀 "A." / "A、" / "(A)"
      var rawText = textOf(item);
      var textMatch = rawText.match(/^\s*\(?\s*([A-F])\s*[.、．)）:：]/);
      if (textMatch) return textMatch[1].toUpperCase();

      return '';
    },


    _matchOptionItem: function (el, answer, forcedType) {
      var items = this._getOptionItems(el);
      if (!items.length) return null;

      var answerStr = String(this._normalizeAnswerValue(answer) || '').trim();
      var answerUpper = answerStr.toUpperCase();
      var isLetterOnly = /^[A-F]$/.test(answerUpper);
      // forcedType：弹窗题的题型由调用方按控件判定好了，
      // 这里再用 _detectQuestionType 重判一遍可能与它不一致（判断题匹配分支因此失效）
      var questionType = forcedType || this._detectQuestionType(el);
      // 位置兜底只在"所有选项都认不出字母"时启用：
      // 学习通的选项永远按 A,B,C… 顺序排列，此时第 n 个就是第 n 个字母。
      // 一旦有任何选项认出了字母，就以认出来的为准，绝不靠位置猜。
      var anyKnownLetter = false;
      for (var p = 0; p < items.length; p++) {
        if (this._inferOptionLetter(items[p], p)) { anyKnownLetter = true; break; }
      }
      var usePositionFallback = !anyKnownLetter && items.length >= 2 && items.length <= 6;

      var positionHit = null;
      var dataHit = null;
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        var letter = '';
        var badge = item.querySelector && item.querySelector('.num_option');
        var dataValue = '';
        var labelValue = '';
        if (badge) {
          dataValue = String(badge.getAttribute('data') || '').trim();
          labelValue = String(textOf(badge) || '').trim();
          letter = (/^[A-F]$/i.test(dataValue) ? dataValue : labelValue).toUpperCase();
        }
        if (!letter) letter = this._inferOptionLetter(item, i);
        if (!letter && usePositionFallback) letter = String.fromCharCode(65 + i);

        var optionText = this._extractOptionText(item);
        if (questionType === 'judge' && this._isJudgeOptionMatch(item, answer, optionText, dataValue, letter)) return item;
        if (isLetterOnly) {
          // 模型/本地答案的字母是**位置字母**（提示词按 DOM 顺序标 A/B/C）；
          // 徽标 data 是平台认的值（randomOptions 下两者不同），只负责最终写入，不负责认选项。
          // 先收位置命中；整圈都没位置命中时才退回 data（兼容确实按 data 字母给的调用方）。
          var posLetter = String.fromCharCode(65 + i);
          if (!positionHit && posLetter === answerUpper) positionHit = item;
          if (!dataHit && letter === answerUpper) dataHit = item;
          continue;
        }
        if (optionText && (optionText === answerStr || optionText.indexOf(answerStr) !== -1 || answerStr.indexOf(optionText) !== -1)) return item;
      }
      return positionHit || dataHit || null;
    },


    /**
     * 点选一个选项 —— 调用返回后，这个选项**一定**处于"已选中"状态（幂等）。
     *
     * 为什么必须幂等（踩过的坑）：原来的顺序是"先按当前状态取反写 class，
     * 再 item.click() + 内层徽标 click()"。单选无所谓，但**复选是开关** ——
     * 站点自己的 click 处理会再切换一次，以及"点 li + 点徽标"本身就是两次，
     * 偶数次点击等于没点。表现是多选**随机少选一项**（用户报的"只选一个"），
     * 接着被判错，再进入"重试还是只选一个"的死循环。
     *
     * 现在的顺序：① 先点击，让站点自己的处理跑起来（它可能在点击时重绘、写隐藏域）；
     * ② 再把**终态**强制写回（class / aria / input.checked / #answer{qid}）。
     * 这样站点那边怎么切都不影响最终状态。
     */
    _clickOptionItem: function (item, inputType) {
      if (!item) return;
      var doc = item.ownerDocument || document;
      // qid 的**三级回退**（历史上只认第一级，于是作业页永远写不进隐藏域）。
      //
      //   ① 选项自身带 qid —— 章节测验的 <li qid="..."> 走这条
      //   ② 向上找最近的 [qid] 祖先 —— 作业/考试页把 qid 挂在容器
      //      `.Cy_TItle[qid]` 上，选项 <li> 自己是干净的
      //   ③ `_getQuestionIdFromElement` —— 它还会试 `.singleQuesId[data]`、
      //      `#answer{qid}` 的 id、以及 `.num_option` 徽标的 name
      //
      // 为什么必须回退：写隐藏域那一段原本要求 `qid && badge` **同时**成立，
      // 而真实作业页两样都没有（无徽标、<li> 无 qid）。于是点击动作照做、
      // 日志照打 "clicked option"，但 #answer{qid} 一直是空串 ——
      // `_getQuizQuestionFilledValue` 返回 ''，`_areQuizAnswersFilled` 判 false，
      // 整卷永不提交。表现就是"AI 扫到题、点了选项、然后什么都不发生"。
      var qid = String((item.getAttribute && item.getAttribute('qid')) || '').trim();
      if (!qid && item.closest) {
        var qidHost = item.closest('[qid], [data-qid]');
        qid = String((qidHost && qidHost.getAttribute && (qidHost.getAttribute('qid') || qidHost.getAttribute('data-qid'))) || '').trim();
      }
      if (!qid) qid = String(this._getQuestionIdFromElement(item) || '').trim();

      var badge = item.querySelector ? item.querySelector('.num_option, .num_option_dx') : null;
      var rawValue = badge ? String(badge.getAttribute('data') || textOf(badge)).trim() : '';
      var letter = /^[A-F]$/i.test(rawValue) ? rawValue.toUpperCase() : rawValue;
      // 没有徽标时（作业/考试页的常态）用 _inferOptionLetter 取字母：
      // 它已经支持 input.value / aria-label / 文本前缀 "A." 等来源。
      // 拿不到就留空 —— 宁可让上层判"未填写"，也不要往隐藏域写错答案。
      if (!letter) {
        var idx = -1;
        try {
          var siblings = item.parentElement ? Array.from(item.parentElement.children) : [];
          idx = siblings.indexOf(item);
        } catch (eIdx) {}
        letter = String(this._inferOptionLetter(item, idx < 0 ? 0 : idx) || '');
      }

      // 控件自身的 value 才是隐藏域的**权威值**，字母只是"认选项"用的。
      //
      // 判断题就是典型：选项文本是 `A. 正确` / `B. 错误`，字母能推出 A/B，
      // 但站点在隐藏域里要的是 `true` / `false`（radio 的 value），
      // 写字母进去会让平台收到一个它不认识的答案 —— 判分必然错。
      // 所以：控件 value 是 `true/false` 这种非字母语义值时，以它为准。
      var controlValue = '';
      try {
        var ctrl = item.querySelector ? item.querySelector('input[type="radio"], input[type="checkbox"], input[type="hidden"]') : null;
        if (!ctrl && item._optionInput) ctrl = item._optionInput;
        if (ctrl) controlValue = String(ctrl.value || ctrl.getAttribute('value') || '').trim();
      } catch (eCtrl) {}
      if (controlValue && !/^[A-F]$/i.test(controlValue)) {
        letter = controlValue;
      }

      // ① 点击：先让站点自己的 handler 跑完
      var input = item.querySelector ? item.querySelector('input[type="' + inputType + '"]') : null;
      if (!input && item._optionInput) {
        var pairedType = String((item._optionInput.getAttribute && item._optionInput.getAttribute('type')) || '').toLowerCase();
        if (pairedType === inputType) input = item._optionInput;
      }

      if (item._optionInput) {
        // 文本与控件分离（作业/考试页）：文本节点上没有任何可点的东西，
        // 直接点配对到的 input —— 事件从 input 冒泡，
        // 站点把 handler 挂在 input / label / li 上都收得到。
        // 必须**先点再置 checked**：复选上"先置 true 再 click"会被再切一次，反而变未选。
        try { item._optionInput.click(); } catch (ePair) {}
      }

      if (input) {
        try { input.checked = true; } catch (e0) {}
        this._dispatchQuizInputEvents(input);
      }

      if (!item._optionInput) {
        // 老引擎把 addChoice(this) / addMultipleChoice(this) 挂在选项宿主（li）上：
        // 点 item 已经触发一次，再点子徽标会冒泡回同一个宿主 —— 同一发切两次 = 复选又取消。
        var clickOnceHost = null;
        try {
          clickOnceHost = item.closest ? item.closest('[onclick*="addChoice"], [onclick*="addMultipleChoice"]') : null;
        } catch (eHost) {}
        try { item.click(); } catch (e) {}
        if (!clickOnceHost && item.querySelector) {
          var clickTarget = item.querySelector('.num_option, .num_option_dx, label, .fl.after');
          // 徽标可能就在 item 自身这一层，重复点同一个元素只会多点一次（复选上就是再取消）
          if (clickTarget && clickTarget !== item) {
            try { clickTarget.click(); } catch (e2) {}
          }
        }
      } else if (inputType === 'radio') {
        // 「文本与控件分离」的作业/考试页（选项文本一列、radio 另一列）：
        // 上面只点了配到的那个 radio，**站点挂在自己 <a>/li 上的选中态样式没被触发** ——
        // 于是 input.checked 是 true、`#answer{qid}` 也写了值，可页面上那道单选
        // **看起来完全没答**。用户 2026-11-10 的原话：「单选题一题也是空着的」，
        // 而同一条卷子的审计写着 `checkedInDom:5 / choice:5`（自证 ok，见 `_auditQuizFillBeforeSubmit`）。
        // 复选**不能**走这一支：复选点第二次就是取消（那正是"多选随机少选一项"的老 bug）。
        // 单选点两次仍是选中（radio 只认"选中"这一态），所以补点文本项是安全的。
        try { item.click(); } catch (eSep) {}
        var sepTarget = null;
        try {
          // 站点把选中态挂在哪一层不固定：`<a>`（作业页常态）、`.fl`、`label`。
          // ⚠️ 带真 href 的链接**绝不点** —— 这段是在整页扫选项里跑的，点错一下就是导航。
          var cands = item.querySelectorAll('a, .fl, .fl.after, label, span');
          for (var c = 0; c < cands.length; c++) {
            var href = String(cands[c].getAttribute && cands[c].getAttribute('href') || '').trim();
            if (href && !/^javascript:/i.test(href)) continue;
            sepTarget = cands[c];
            break;
          }
        } catch (eSep2) {}
        if (sepTarget && sepTarget !== item) {
          try { sepTarget.click(); } catch (eSep3) {}
        }
      }

      // ② 写回终态
      //
      // 拆成两段的原因（原本 `qid && badge` 一个大 if 把两件事焊死了）：
      //   - 徽标那组操作（.choice{qid} 的 class、aria）**只在有 badge 时**做，
      //     因为它就是给徽标用的；
      //   - 写隐藏域 #answer{qid} **只要有 qid 就必须做** —— 那是平台提交时读的字段，
      //     也是插件自己判"填没填"的依据。作业/考试页没有徽标，
      //     焊在一起就等于"点了选项但隐藏域永远空着"，整卷永不提交。
      // ⚠️ 选中态**不能**跟 qid 绑在一起。原来写的是 `if (qid && badge)`：
      // qid 抓不到时连 `.check_answer` 都不加 —— 页面看起来完全没选中，
      // 可 input.checked 已经是 true，_getQuizQuestionFilledValue 又说"填了"，
      // 于是提交照常放行。用户看到的就是「单选题不答」。
      // 现在：只要有徽标就写选中态；跨组清理有 qid 用 qid，没有就清同组兄弟。
      if (badge) {
        if (inputType === 'radio') {
          if (qid) {
            Array.from(doc.querySelectorAll('.choice' + qid)).forEach(function (node) {
              node.classList.remove('check_answer');
            });
          } else if (item.parentElement) {
            Array.from(item.parentElement.children).forEach(function (sib) {
              var sibBadge = sib.querySelector && sib.querySelector('.num_option, .num_option_dx');
              if (sibBadge && sibBadge !== badge) sibBadge.classList.remove('check_answer');
            });
          }
          badge.classList.add('check_answer');
          Array.from(item.parentElement ? item.parentElement.children : []).forEach(function (sibling) {
            if (sibling !== item) {
              sibling.setAttribute('aria-checked', 'false');
              sibling.setAttribute('aria-pressed', 'false');
            }
          });
        } else {
          // 复选**只加不减**：取消是 _clearMultiChoiceSelection 的职责。
          badge.classList.add('check_answer_dx');
        }
      }

      // qid 抓不到时留一条 warn：平台读的是 #answer{qid}，没有 qid 就等于
      // 「点了、也选中了，但提交上去的是空」——这是最难从截图看出来的失败。
      // ⚠️ 但这句话**只对「这份文档真的靠隐藏域交卷」成立**。视频内嵌弹题、以及一批
      // 「点完由弹窗自己的 JS 直接交卷」的题，整份文档里一个 `[id^=answer数字]` 都没有 ——
      // 那里读不到 qid 是**形状不同**，不是失败。不加这道闸的现场后果：每 90 秒刷一条
      // warn 把右下角点成「注意」，还把真正的失败挤出 200 条日志环（2026-11-15 实测）。
      if (!qid) {
        var hiddenAnswerFamily = false;
        try {
          var probes = doc.querySelectorAll('[id^="answer"], [name^="answer"]');
          for (var pi = 0; pi < probes.length; pi++) {
            var one = String((probes[pi].id || probes[pi].getAttribute('name') || '')).trim();
            // 认「answer + 数字」这一族（`#answer{qid}` 就是平台提交时读的那个字段名）；
            // 宽松的 `answerBox` 那种形状不许把这条 warn 重新点亮。
            if (/^answer\d/i.test(one)) { hiddenAnswerFamily = true; break; }
          }
        } catch (eProbe) {}
        if (hiddenAnswerFamily) {
          emitRuntimeLog('warn', 'option clicked without qid', {
            text: textOf(item).slice(0, 30),
            letter: String(letter || '').slice(0, 4)
          });
        }
      }
      if (qid) {
        item.setAttribute('aria-checked', 'true');
        item.setAttribute('aria-pressed', 'true');

        var hidden = doc.getElementById('answer' + qid);
        if (hidden) {
          var value = letter;
          if (inputType !== 'radio') {
            // 隐藏域必须是**全部已选项**的并集，而不是刚点的那一个字母 ——
            // 否则多选提交上去永远只有最后一项。
            value = '';
            if (badge) {
              Array.from(doc.querySelectorAll('.choice' + qid)).forEach(function (node) {
                if (node.classList.contains('check_answer_dx')) {
                  value += String(node.getAttribute('data') || '').trim();
                }
              });
            } else {
              // 无徽标（作业/考试页）：只能按"本组当前勾选的 input"汇总。
              // 先清空再按勾选态重算，避免把上一轮遗留的字母一起带上。
              var picked = [];
              try {
                var ipts = Array.from(doc.querySelectorAll('input[type="' + inputType + '"][name="answer' + qid + '"]'));
                ipts.forEach(function (ip, order) {
                  if (!ip.checked) return;
                  var l = String(ip.value || ip.getAttribute('value') || '').trim();
                  if (!/^[A-F]$/i.test(l)) l = String.fromCharCode(65 + order);
                  picked.push(l.toUpperCase());
                });
              } catch (ePick) {}
              picked.sort();
              value = picked.join('');
            }
            // 平台要求多选答案**按字母序**（#232 现场实测：点击序 BAC/CDA 被回「作业提交失败！」，
            // 同一份选择按 ABC/ACD 提交即 success）。randomOptions 下徽标 data 与 DOM 次序无关，
            // 这里必须自己排序 —— 站点自己的 addChoice 也是按它那边的顺序拼，不能指望我们跟它一致。
            value = String(value || '').replace(/\s+/g, '').split('').sort().join('');
          }
          if (value) {
            hidden.value = value;
            this._dispatchQuizInputEvents(hidden);
            // 记下**我们写进去的值**。站点自己的 handler 可能在这之后又改一遍 ——
            // 现场实测：我们按 A→B→C→D 点，最终字段却是 DBAC（既非点击序也非字母序），
            // 说明有人在我们之后重写了它。把 ours 与提交前那条 answer field 日志一比，
            // 就能立刻分辨「我们的值生效了」还是「被平台覆盖了」。
            console.log('[Omitone] answer field written qid=', qid, 'ours=', value);
          }
        }
      }

      if (input) {
        try { input.checked = true; } catch (e3) {}
      }
      console.log('[Omitone] clicked option qid=', qid, 'letter=', letter, 'type=', inputType);
    },


    /**
     * 某个答案（字母或选项文本）对应的选项**当前是否已选中**。
     *
     * 只给"点完之后校验"用（多选重灾区）。**认不出来时返回 true** ——
     * 宁可少修一次，也不要对已经选中的复选项再点一下：复选上多点一次就是取消，
     * 那正是要修掉的病。
     */
    _isChoiceValueSelected: function (root, value, type) {
      if (!root) return true;
      var item = this._matchOptionItem(root, value, type);
      if (!item) return false;
      var badge = item.querySelector ? item.querySelector('.num_option, .num_option_dx') : null;
      if (badge && badge.classList) {
        if (badge.classList.contains('check_answer_dx') || badge.classList.contains('check_answer')) return true;
      }
      var aria = item.getAttribute ? String(item.getAttribute('aria-checked') || '') : '';
      if (aria === 'true') return true;
      var input = item.querySelector ? item.querySelector('input[type="checkbox"], input[type="radio"]') : null;
      if (!input && item._optionInput) input = item._optionInput; // 文本与控件分离时控件挂在配对节点上
      if (input) return !!input.checked;
      return true;
    },


    /**
     * 该用哪种控件去点：'radio' / 'checkbox'。
     *
     * 题型明确时照题型走；题型未知（弹题那条路）时按**控件形态**判 ——
     * 页面里有复选就按复选填，这与原 `_fillPopupAnswer` 的行为一致。
     */
    _choiceInputTypeFor: function (root, type) {
      if (type === 'multiple') return 'checkbox';
      if (type === 'single' || type === 'judge') return 'radio';
      var checkboxes = 0;
      if (root && root.querySelectorAll) {
        try { checkboxes = root.querySelectorAll('input[type="checkbox"], [role="checkbox"]').length; } catch (e) {}
      }
      return checkboxes ? 'checkbox' : 'radio';
    },


    /**
     * 多选题"最少该选几项"。
     *
     * ⚠️ **不能一律钉成 2**：学习通的"不定项选择题"允许多选也允许单选，
     * 钉成 2 会把本来正确的单答案判成无效，反而更卡。所以按题型名区分，
     * 认不出来时取 1（保守，宁可维持旧行为）。
     */
    _getMultiChoiceMinSelections: function (root) {
      var name = '';
      if (root && root.getAttribute) {
        name = String(root.getAttribute('typename') || root.getAttribute('typeName') || '').trim();
        if (!name && root.querySelector) {
          var titleEl = root.querySelector('.newZy_TItle');
          if (titleEl) name = textOf(titleEl);
        }
      }
      if (!name && root) name = textOf(root).slice(0, 80);
      if (/不定项/.test(name)) return 1;
      if (/多选|多项|多重/.test(name)) return 2;
      return 1;
    },


    /**
     * 把一个字母扩成"含它的相邻组合"，用于模型只给了一个字母的多选题。
     *
     * 这是**纯本地**补救：不发新请求，因此不产生任何 token。
     * 依据是"复选题两项答案远比一项常见"。
     *
     * ⚠️ `banned` 是**必须**传的：本函数是确定性的（答 "A" 永远补成 "AB"），
     * 如果不避开已经判错的组合，"换别的组合"这句承诺就是空的 —— 实测会无限重交。
     */
    _expandMultiChoiceLetters: function (letters, min, root, banned) {
      var out = (letters || []).slice();
      var target = Math.max(2, min || 2);
      var total = this._getOptionItems(root).length;
      if (total < 2 || total > 8) total = 6;
      var pool = [];
      for (var i = 0; i < total; i++) pool.push(String.fromCharCode(65 + i));

      // 已经判错的组合绝不再补出来 —— 否则会陷入
      //「补成 AB → 判错 → AB 进禁选 → 又补成 AB」的死循环（现场表现是反复重交）。
      var bannedSet = banned || [];
      var isBanned = function (combo) {
        if (!bannedSet.length) return false;
        var sorted = combo.slice().sort();
        var canonical = null;
        try { canonical = this._canonicalQuizAnswerForQuestion(sorted, 'multiple', { _element: root }); } catch (e) {}
        if (!canonical) canonical = sorted.join('');
        return bannedSet.indexOf(canonical) !== -1;
      }.bind(this);

      for (var j = 0; j < out.length && out.length < target; j++) {
        var idx = pool.indexOf(out[j]);
        if (idx < 0) continue;
        // 优先"紧邻的下一个"，其次上一个，最后再往后挑 —— 相邻组合最常见
        var candidates = [pool[idx + 1], pool[idx - 1], pool[idx + 2], pool[idx + 3]];
        for (var c = 0; c < candidates.length && out.length < target; c++) {
          var cand = candidates[c];
          if (!cand || out.indexOf(cand) !== -1) continue;
          if (isBanned(out.concat([cand]))) continue;   // ← 这个组合判错过，换下一个候选
          out.push(cand);
        }
      }
      return out.sort();
    },


    /**
     * 把一个答案规整成"要点的选项列表"。
     *
     * 兼容模型的各种写法：数组 `["A","C"]`、带分隔符 `"A,C"`/`"A、C"`、
     * **不带分隔符的连写** `"AC"`、以及整段选项文本。
     * 最后一种在弹题里很常见（模型不认字母表，直接抄选项文字）。
     */
    _normalizeChoiceAnswerValues: function (answer, type, root) {
      var value = this._normalizeAnswerValue(answer);
      var values = [];
      if (Array.isArray(value)) {
        values = value.map(function (v) { return String(v == null ? '' : v).trim(); }).filter(Boolean);
      } else {
        var raw = String(value == null ? '' : value).trim();
        if (!raw) return [];
        if (/^[A-F,，、;；\s]+$/i.test(raw)) {
          values = raw.replace(/[，、;；\s]+/g, ',').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
          // "AC" 这种连写：长度 > 1 的单个 token 按单字母拆开
          if (values.length === 1 && values[0].length > 1) values = values[0].split('');
        } else {
          values = [raw];
        }
      }

      // 去重：多选里同一个字母点两次 = 取消（复选是开关）
      var seen = {};
      values = values.filter(function (v) {
        var key = String(v).toUpperCase();
        if (seen[key]) return false;
        seen[key] = true;
        return true;
      });

      if (type === 'multiple') {
        var letters = values.filter(function (v) { return /^[A-F]$/i.test(v); }).map(function (v) { return v.toUpperCase(); });
        // ⚠️ 必须**排序**，不能沿用模型给的顺序。
        // 本文件对多选答案的"规范形式"是排过序的（见 `_canonicalQuizAnswer` 末尾的 `.sort()`），
        // 而**点选顺序决定平台隐藏域 `#answer{qid}` 的内容** ——
        // 模型回 ["D","B","A","C"] 时我们按原序点，隐藏域就成了 "DBAC"，
        // 而规范形式是 "ABCD"。现场实测：顺序碰巧对时能过、不对就判错重交（用户报"时灵时不灵"）。
        if (letters.length > 1) letters = letters.slice().sort();
        var min = this._getMultiChoiceMinSelections(root);
        if (letters.length >= 1 && letters.length < min) {
          // ⚠️ 补选前**必须**先拿禁选集合。_expandMultiChoiceLetters 是确定性的
          //（答 "A" 永远补成 "AB"），而补选发生在 _avoidKnownWrongAnswer **之后** ——
          // 于是「补成 AB → 判错 → AB 进禁选 → 模型仍答 A → 又补成 AB」无限循环。
          // 现场表现：作业页反复重交（用户报「重复刷」）。
          var bannedSet = [];
          try {
            bannedSet = this._getKnownWrongCanonicalSet({ _element: root }, 'multiple', root.ownerDocument) || [];
          } catch (eB) { bannedSet = []; }
          // ⚠️ **只在模型给的组合已经试过且失败时**才补选。
          //
          // 1.1.5 加这个补选的目的，看它自己的记录是「让重试别总在"只选一项"里打转」——
          // 是个**分散重试**的启发式，**不是**平台约束。
          // 而用户实测推翻了那个隐含前提：**多选只选一个照样能提交成功**。
          // 所以第一次就凭空补一项 = 造一个模型没给的答案 —— 那正是判错的一个来源。
          // 现在只在"这个组合已经判错过"时才补（那种情况下不补就只会原地打转）。
          var mineCanonical = letters.slice().sort().join('');
          var alreadyFailed = bannedSet.indexOf(mineCanonical) !== -1;
          var expanded = alreadyFailed
            ? this._expandMultiChoiceLetters(letters, min, root, bannedSet)
            : letters;
          if (expanded.length > letters.length) {
            emitRuntimeLog('warn', 'multiple choice answer expanded locally', {
              from: letters.join(''), to: expanded.join(''), minSelections: min,
              avoidedWrong: bannedSet.length ? bannedSet.join(',') : ''
            });
          } else if (bannedSet.length) {
            emitRuntimeLog('warn', 'multiple choice expansion blocked by wrong-answer cache', {
              letters: letters.join(''), minSelections: min, wrongs: bannedSet.join(',')
            });
          }
          var texts = values.filter(function (v) { return !/^[A-F]$/i.test(v); });
          return expanded.concat(texts);
        }
        // 不需要补选时，也按**排序后**的字母返回 ——
        // 与 `_canonicalQuizAnswer` 的规范形式保持一致，否则隐藏域又变成乱序。
        if (letters.length) {
          return letters.concat(values.filter(function (v) { return !/^[A-F]$/i.test(v); }));
        }
      }
      return values;
    },


    /**
     * 选项答案填充的**唯一入口**（单选 / 判断 / 多选共用，章节小测与视频弹题共用）。
     *
     * 参数：
     *   root      题目元素或弹窗元素
     *   answer    模型给的答案（数组 / 字母 / 连写字母 / 选项文本都行）
     *   type      题型；传空串表示"交给 _matchOptionItem 自己判"（判断题要靠它）
     *   inputType 强制控件类型（'radio' / 'checkbox'）；不传则按题型或控件形态推
     *
     * 返回**成功点上的选项数**；0 表示一个都没匹配上（调用方不该点提交）。
     */
    _applyChoiceAnswer: function (root, answer, type, inputType) {
      if (!root) return 0;
      var kind = inputType || this._choiceInputTypeFor(root, type);
      var values = this._normalizeChoiceAnswerValues(answer, type, root);
      if (!values.length) return 0;

      // 复选先清空：上一轮留下的选择会让"这轮点了几项"完全失真
      if (kind === 'checkbox') this._clearMultiChoiceSelection(root);

      var clicked = 0;
      for (var i = 0; i < values.length; i++) {
        var item = this._matchOptionItem(root, values[i], type);
        if (!item) continue;
        this._clickOptionItem(item, kind);
        clicked++;
      }

      // 校验 + 修补：站点自己的 handler 可能把刚点上的又切掉了（复选重灾区）。
      // 只补"该选却没选中"的 —— 绝不碰已经选中的，避免把复选又切回去。
      if (kind === 'checkbox' && clicked > 1) {
        for (var j = 0; j < values.length; j++) {
          if (this._isChoiceValueSelected(root, values[j], type)) continue;
          var again = this._matchOptionItem(root, values[j], type);
          if (!again) continue;
          this._clickOptionItem(again, kind);
        }
      }
      return clicked;
    },


    _fillChoice: function (el, answer, inputType) {
      // type 传空串：让 _matchOptionItem 自己判题型 —— 判断题的匹配分支靠它，
      // 硬编码成 'single' 会让"正确/错误"这类答案匹配不上（老实现就是这样绕开的）。
      var clicked = this._applyChoiceAnswer(el, answer, '', inputType);
      if (clicked) return;

      // ⚠️ 匹配不上就空着 = 整卷永远交不出去。实测（2026-11-10）：
      // 题干/选项还在 font-cxsecret 密文态时，模型给的字母对不上任何选项，
      // 单选就静默留空；用户看到的是「单选题不答，多选乱选反而没问题」。
      // 单选/判断这里补一次兜底：按候选顺序选一个（避开已判错的），
      // 宁可填一个可能错的，也不要交白卷 —— 与多选本地作答同一策略。
      var type = this._detectQuestionType(el);
      if (type !== 'single' && type !== 'judge') {
        console.warn('[Omitone] no matching option for answer', answer, textOf(el).slice(0, 120));
        return;
      }
      var fallback = this._chooseFallbackQuizAnswer(type, { _element: el }, null, '', 1);
      if (!fallback) {
        console.warn('[Omitone] no matching option and no fallback', answer, textOf(el).slice(0, 120));
        return;
      }
      var retried = this._applyChoiceAnswer(el, fallback, type, inputType);
      emitRuntimeLog('warn', 'single choice matched nothing, fallback picked', {
        answer: String(answer == null ? '' : answer).slice(0, 20),
        fallback: String(fallback).slice(0, 4),
        clicked: retried,
        type: type
      });

      // 连兜底都一个点不上 —— 这一题的结构我们没认出来。把它的形状抄一份进日志
      // （每题只记一次），下一次就能直接照着改，不用再靠猜。
      if (!retried && !el._omFillDiagAt) {
        el._omFillDiagAt = Date.now();
        var countIn = function (sel) {
          try { return el.querySelectorAll(sel).length; } catch (e) { return -1; }
        };
        emitRuntimeLog('warn', 'quiz fill: no clickable option in question', {
          title: textOf(el).replace(/\s+/g, ' ').slice(0, 30),
          tag: String(el.tagName || '').toLowerCase(),
          cls: String(el.className || '').slice(0, 60),
          qid: this._getQuestionIdFromElement(el) || '',
          li: countIn('li'),
          label: countIn('label'),
          radio: countIn('input[type="radio"]'),
          checkbox: countIn('input[type="checkbox"]'),
          optionCls: countIn('[class*="option"]'),
          choiceCls: countIn('[class*="choice"]'),
          html: String(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 220)
        });
      }
    },


    _clearMultiChoiceSelection: function (el) {
      if (!el) return;
      var doc = el.ownerDocument || document;
      var qid = this._getQuestionIdFromElement(el);
      try {
        var badges = qid ? doc.querySelectorAll('.choice' + qid) : el.querySelectorAll('.num_option_dx, [role="checkbox"]');
        Array.from(badges).forEach(function (node) {
          node.classList.remove('check_answer_dx');
          var item = node.closest ? node.closest('li, label, [role="checkbox"]') : null;
          if (item) {
            item.setAttribute('aria-checked', 'false');
            item.setAttribute('aria-pressed', 'false');
          }
        });
        Array.from(el.querySelectorAll('input[type="checkbox"]')).forEach(function (input) {
          input.checked = false;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        var hidden = qid && doc.getElementById ? doc.getElementById('answer' + qid) : this._findQuizAnswerInput(el, qid);
        if (hidden) {
          hidden.value = '';
          hidden.dispatchEvent(new Event('input', { bubbles: true }));
          hidden.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } catch (e) {}
    },


    _fillMultiChoice: function (el, answers) {
      this._applyChoiceAnswer(el, answers, 'multiple', 'checkbox');
    },


    /**
     * 填空题：把答案分段写进题目容器里的**每一个文本框**，并同步隐藏答案域。
     *
     * 分段口径见 `_splitFillAnswerParts`（真源 `|||`，非常规分隔符要段数对上才认）。
     *
     * 返回真正写到的可见答题控件数（0 = 这道题在我们眼里一个答题框都没有）。
     * 这个返回值是给 `_fillAnswers` 的：只写进隐藏域、可见框却空着，
     * 就是用户报的「长题不答、卷子照交」—— 光看审计里的 withValue 是看不出来的。
     */
    _fillText: function (el, answer) {
      var value = this._normalizeAnswerValue(answer);
      var inputs = Array.from(el.querySelectorAll('input[type="text"], input:not([type])'));
      if (!inputs.length) {
        // ⚠️ 有的「填空题」答题框**根本不是 input，而是一个富文本编辑器**（UEditor 的 iframe）。
        // 现场实测（诊断日志，2026-10-10）：25 题里恰好有 2 道填空题是
        // `textInputs: 0, richEditors: 1` —— 于是这里 `return` 掉、**那两题永远填不上**，
        // 表单永远不满 → 永不提交 → 整卷每 30 秒重来一轮（用户看到的"一直卡住"）。
        // 题型判定按 `typename`（"填空题"）给了 'fill'，可填答路径却只认 input，
        // 两边对"填空题"的理解不一致 —— 这是这条 bug 的根。
        // 交给简答那条路：它会写 textarea / iframe 正文，**并且同步隐藏答案域**。
        //
        // ⚠️ 顺手留一条日志：这条兜底**跑没跑**、以及**上游给的答案是不是空的**，
        // 必须能从日志分辨 —— 上一版兜底是静默的，结果"修复到底装上了没有"
        // 只能靠猜（现场日志里那两题一模一样地未填，分不清是"没跑到"还是"答案是空的"）。
        try {
          // ⚠️ page.js 跑在**页面上下文**，这里只有 `emitRuntimeLog`；
          //    `appendRuntimeLog` 是 content.js 的，写了就是 ReferenceError
          //    （被下面的 catch 吞掉 = 这条日志等于没打）。上一版就栽在这。
          emitRuntimeLog('warn', 'fill fallback: rich editor', {
            qid: String(this._getQuestionIdFromElement(el) || '').slice(0, 24),
            emptyAnswer: !String(value == null ? '' : value).trim()
          });
        } catch (eLog) {}
        // 现场（2026-11-26 线性代数作业）：填空题的每个空是一只富文本 textarea，
        // 旧兜底把整串 `14|||-14|||-11` 写进了**每一只**框，用户看到的是分隔符垃圾。
        // 这里先把 `|||` 按空切开，再逐框写一条；分不到才退回旧的一整串。
        try {
          // 数组答案（模型按多空直接回 JSON 数组）在富文本分支里以前会被 String() 拼成
          // `14,-14,-11,-11`，既分不进四个框、又不像 `|||` 那样能被拆开。先统一成 `|||`。
          var richValue = Array.isArray(value)
            ? value.map(function (part) { return String(part == null ? '' : part).trim(); }).join('|||')
            : String(value == null ? '' : value);
          var richTargets = this._collectAnswerEditableNodes(el) || [];
          var wantedParts = this._splitFillAnswerParts(richValue, 2).parts.length;
          // 富文本 iframe 常常比题干晚一拍长出来：先写到的框可能只有一只，多空就会漏。
          // 留一个有界的补写窗口，让 UEditor 把其余空框挂上来后再按空分发一次。
          if (wantedParts > 1 && richTargets.length < wantedParts) {
            var richRetry = Number(el._omFillRichRetry || 0);
            if (richRetry < 3) {
              el._omFillRichRetry = richRetry + 1;
              try {
                emitRuntimeLog('info', 'fill rich blanks waiting for editors', {
                  qid: String(this._getQuestionIdFromElement(el) || '').slice(0, 24),
                  targets: richTargets.length,
                  parts: wantedParts,
                  retry: richRetry + 1
                });
              } catch (eRichLog) {}
              var retrySelf = this;
              setTimeout(function () {
                try { retrySelf._fillText(el, answer); } catch (eRichRetry) {}
              }, 900);
            }
          }
          if (richTargets.length > 1) {
            var rawRich = richValue.trim();
            var splitRich = this._splitFillAnswerParts(rawRich, richTargets.length);
            if (splitRich.parts.length === richTargets.length) {
              var richWritten = 0;
              for (var rt = 0; rt < richTargets.length; rt++) {
                if (this._writeAnswerText(richTargets[rt], splitRich.parts[rt])) richWritten++;
              }
              try {
                var docRich = el.ownerDocument || document;
                var qidRich = this._getQuestionIdFromElement(el);
                var hiddenRich = (qidRich && docRich.getElementById)
                  ? docRich.getElementById('answer' + qidRich)
                  : this._findQuizAnswerInput(el, qidRich);
                if (hiddenRich) {
                  hiddenRich.value = splitRich.parts.join('');
                  hiddenRich.dispatchEvent(new Event('input', { bubbles: true }));
                  hiddenRich.dispatchEvent(new Event('change', { bubbles: true }));
                }
              } catch (eHiddenRich) {}
              emitRuntimeLog('info', 'fill rich blanks distributed', {
                count: richTargets.length,
                mode: splitRich.mode,
                qid: String(this._getQuestionIdFromElement(el) || '').slice(0, 24)
              });
              return richWritten;
            }
          }
        } catch (eRich) {}
        // 只有一只富文本框时，多空答案不能再把 `|||` 原样写进去；用中文分号连成一句人话。
        var oneBoxValue = richValue;
        try {
          var oneBoxParts = this._splitFillAnswerParts(oneBoxValue, 2);
          if (oneBoxParts.parts.length > 1) oneBoxValue = oneBoxParts.parts.join('；');
        } catch (eOneBox) {}
        return this._fillTextarea(el, oneBoxValue);
      }

      var values = [];
      var splitMode = 'llm-array';
      if (Array.isArray(value)) {
        values = value.map(function (item) {
          return String(this._normalizeAnswerValue(item) == null ? '' : this._normalizeAnswerValue(item)).trim();
        }.bind(this));
      } else {
        var raw = String(value == null ? '' : value).trim();
        var split = this._splitFillAnswerParts(raw, inputs.length);
        values = split.parts;
        splitMode = split.mode;
      }
      if (inputs.length >= 2 && values.length !== inputs.length) {
        this._noteFillSplitMismatch(el, inputs.length, values, splitMode);
      }

      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      inputs.forEach(function (input, i) {
        var text = '';
        if (values.length) {
          text = values[i] != null ? values[i] : values[values.length - 1];
        }
        if (setter && setter.set) setter.set.call(input, text);
        else input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        // 部分页面靠 keyup/blur 监听把可见框内容同步到隐藏答案域
        input.dispatchEvent(new Event('keyup', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
      });

      // 关键：填空题同样要写隐藏答案域 #answer{qid}，否则插件判定"未填写"不会提交，
      // 提交时平台读隐藏域也会丢答案
      try {
        var doc = el.ownerDocument || document;
        var qid = this._getQuestionIdFromElement(el);
        var hidden = (qid && doc.getElementById) ? doc.getElementById('answer' + qid) : this._findQuizAnswerInput(el, qid);
        if (hidden) {
          hidden.value = values.join('');
          hidden.dispatchEvent(new Event('input', { bubbles: true }));
          hidden.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } catch (e) {}
      return inputs.length;
    },


    /**
     * 一字符串的填空答案切成「每空一段」。
     *
     * 真源约定是 `|||`（`libs/prompt.js` 的 FORMAT_HINT），**无条件按它切**。
     * 但模型会自己发明分隔符：现场实测（GitHub issue #2，2026-11-19，四个空的填空）
     * 回的是 `答案A///答案B///答案C///答案D` —— 我们认不出来就当**一整串答案**，
     * 于是 `_fillText` 那条"分不到就重复最后一格"的兜底把**同一串**写进四格，
     * 正是用户那句「四个空都填了一样的错误答案」。
     *
     * 所以非常规分隔符只认**切出来的非空段数正好等于答题框数**：段数对不上说明这串
     * 本来就不是按空写的（答案里常有 `2024/07`、`3/4` 这种），照旧整串交出去，
     * 由 `_noteFillSplitMismatch` 单独说一声「拆不出来」，不许悄悄当切好了。
     * 候选只放**三枚同形**与**两枚同形**的符号：单枚 `/`、`|`、`、` 在答案内部太常见，
     * 有段数这道闸也照样会切错，宁可不切。
     *
     * @returns {{parts: string[], mode: string}} mode 是给日志的那一格，不参与判定
     */
    _splitFillAnswerParts: function (raw, boxCount) {
      var text = String(raw == null ? '' : raw);
      if (text.indexOf('|||') !== -1) {
        return { parts: text.split('|||').map(function (part) { return part.trim(); }), mode: 'normal' };
      }
      if (boxCount >= 2) {
        var loose = ['///', '｜｜｜', '//'];
        for (var i = 0; i < loose.length; i++) {
          if (text.indexOf(loose[i]) === -1) continue;
          var trial = text.split(loose[i])
            .map(function (part) { return String(part).trim(); })
            .filter(function (part) { return part.length > 0; });
          if (trial.length === boxCount) return { parts: trial, mode: 'loose:' + loose[i] };
          // 认出了分隔符却对不上空数：交回整串，但把这一型留给日志
          return { parts: [text.trim()], mode: 'loose-count-off:' + loose[i] };
        }
      }
      return { parts: [text.trim()], mode: text.trim() ? 'none' : 'empty' };
    },


    /**
     * 「答案段数和答题框数对不上」单独占一格 —— 同一道题的同一形状只说一次。
     *
     * 必须分格：现场只看到「四格一样的答案」这一句症状，而**三种成因修法完全不同** ——
     * 模型只给了一串（`none`）、给了 `///` 却只有两段（`loose-count-off`）、
     * `|||` 本身就切出三段（`normal`）。压成一句话就等于下次还得重查（AGENTS §2 #12）。
     */
    _noteFillSplitMismatch: function (el, boxes, parts, mode) {
      var qid = '';
      try { qid = String(this._getQuestionIdFromElement(el) || ''); } catch (eQ) {}
      var key = (qid || 'anon') + '|' + boxes + '|' + parts.length + '|' + mode;
      this._fillSplitNotified = this._fillSplitNotified || Object.create(null);
      if (this._fillSplitNotified[key]) return;
      this._fillSplitNotified[key] = true;
      emitRuntimeLog('warn', 'fill answers not splittable per blank', {
        qid: qid.slice(0, 24),
        boxes: boxes,
        parts: parts.length,
        separator: mode,
        emptyAnswer: !parts.some(function (part) { return String(part).trim(); }),
        hint: parts.length === 1
          ? '整串答案写进了每一格（不留白是批次 16 的口径），所以这几格内容相同'
          : '段数与格子数不一致，多出来的格子重复最后一格'
      });
    },


    /**
     * 文字题（简答，以及答题框不是 input 的填空）的填答。
     *
     * 返回**真正写到的可见答题控件数**（富文本 iframe 正文也算）。这条计数是为
     * 「长题不答」准备的：原先下面三档都找不到时，只有末尾那个隐藏域会写上值，
     * 于是页面上答题框完全空着、判定却读得到值、审计报 withValue=total、卷子直接交出去。
     */
    _fillTextarea: function (el, answer) {
      var value = String(this._normalizeAnswerValue(answer) || '');
      var targets = this._collectAnswerEditableNodes(el);
      var written = 0;
      for (var t = 0; t < targets.length; t++) {
        if (this._writeAnswerText(targets[t], value)) written++;
      }

      var iframes = Array.from(el.querySelectorAll('iframe'));
      for (var i = 0; i < iframes.length; i++) {
        try {
          var body = iframes[i].contentDocument && iframes[i].contentDocument.body;
          if (body) {
            body.innerHTML = this._answerToHtml(value);
            written++;
          }
        } catch (e) {}
      }

      // 简答题同样要同步隐藏答案域：平台提交时读的是 #answer{qid}，
      // 只写 textarea/富文本编辑器的话，页面自身 JS 不一定会把内容回填进去。
      // ⚠️ 这一档**不算进 written** —— 它就是「只有隐藏域有值、答题框却空着」的来源。
      try {
        var doc = el.ownerDocument || document;
        var qid = this._getQuestionIdFromElement(el);
        var hidden = (qid && doc.getElementById) ? doc.getElementById('answer' + qid) : this._findQuizAnswerInput(el, qid);
        if (hidden && value) {
          // 可见控件可能就是这一个 `#answer{qid}`（简答的常见形状）—— 上面已经用
          // 原型 setter 写过同一串文本，这里再直接赋值一次是幂等的，
          // 但**不能省**：万一 `_writeAnswerText` 那一路抛错了，隐藏域就是唯一的兜底。
          hidden.value = value;
          hidden.dispatchEvent(new Event('input', { bubbles: true }));
          hidden.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } catch (e) {}
      return written;
    },


    /**
     * 「这份文档本身像不像一张卷子」的最便宜探针：一个并集选择器，不做容器去重。
     *
     * 只用来决定「要不要继续往下找文档」，所以必须便宜 —— `_collectQuestionContainers`
     * 要把整串选择器逐个试到底并去重，放在帧循环里会拖慢每一次 tick。
     */
    _docHasQuizPaperShape: function (doc) {
      if (!doc || !doc.querySelector) return false;
      try {
        return !!doc.querySelector(this._quizContainerSelector + ', input[id^="answertype"]');
      } catch (e) {
        return false;
      }
    },


    /**
     * 往下找「真正装着题目那份文档」：广度优先、深度有界（≤3 层帧、每层最多 12 帧）。
     *
     * 只在外层文档一道题都收不着时才被调用，所以它改的是「文档挑错了」这一类，
     * 本来就传对文档的十几条读路径一步都不走这条路。
     * 跨域帧一律走 `_safeDocOf` —— 裸读 `.document` 抛的 SecurityError
     * 会静默打断整轮 tick（AGENTS §2 #1）。
     */
    _findQuizPaperDocumentBelow: function (rootDoc, depth) {
      if (!rootDoc || (depth || 0) >= 3) return null;
      var frames = [];
      try { frames = Array.prototype.slice.call(rootDoc.querySelectorAll('iframe'), 0, 12); } catch (e) { return null; }
      // 学习通把卷子放在 `#frame_content` 里，DOM 顺序却常排在其它任务点帧之后 —— 先看它
      frames.sort(function (a, b) { return (b.id === 'frame_content' ? 1 : 0) - (a.id === 'frame_content' ? 1 : 0); });
      var subDocs = [];
      for (var i = 0; i < frames.length; i++) {
        var direct = this._safeDocOf(frames[i]);
        if (!direct) continue;
        if (this._docHasQuizPaperShape(direct)) return direct;
        subDocs.push(direct);
      }
      for (var s = 0; s < subDocs.length; s++) {
        var deeper = this._findQuizPaperDocumentBelow(subDocs[s], (depth || 0) + 1);
        if (deeper) return deeper;
      }
      return null;
    },


    _resolveQuizAnswerDocument: function (preferredDoc) {
      // 最后一个兜底 `|| document` 不能省：题目可能就在顶层文档里（页面没有 #iframe，
      // 或者题目被 _walkDocuments 在更深的 iframe 中找到）。
      // 旧实现此时返回 null，_getQuizQuestionFilledValue 随即返回空串，
      // 于是"答案明明已经填进 DOM 却判定未填写"，_areQuizAnswersFilled 永远 false，
      // 提交被永久阻塞 —— 表现为答题跑完但从不交卷。
      var doc = preferredDoc || this._getMainDocument() || document;
      if (!doc) return null;
      // ⚠️ 一层 `#frame_content` 跳转改成了有界深走。真实拓扑比想象深（2026-11-11 实测）：
      //   top(/mycourse/studentstudy) → #iframe(/knowledge/cards)
      //     → iframe.ans-attach-(work 模块) → #frame_content(/work/doHomeWorkNew)  ← 卷子在这里
      // 旧实现只在卡片文档里找一个 id=`frame_content` 的节点，卡片文档没有这个 id，
      // 于是原样返回卡片文档：这份文档上抠题抠出 0 道，而 `_isDocumentFrameFinished`
      // 却当场为真（每张任务点后面都写着「已完成」）——「题还没做」被读成
      // 「这一节已完成」，直接翻下一节（用户：「怎么说已完成了？」）。
      if (this._docHasQuizPaperShape(doc)) return doc;
      return this._findQuizPaperDocumentBelow(doc, 0) || doc;
    },


    /**
     * 富文本答题框（UEditor 的 iframe）里的答案文本。
     *
     * ⚠️ 判定必须与填答**对称**：`_fillTextarea` 会写 textarea / iframe 正文 + 隐藏域，
     * 而这里如果不读 iframe 正文，就会出现"**填了却判成未填**"——
     * 现场实测（2026-10-10）：两道填空题的答题框就是一个 iframe，
     * 日志里 `fill fallback: rich editor {"emptyAnswer":false}` 说明填答已跑到、答案非空，
     * 可 `unfilledCount` 仍是 2 → 表单永远不满 → 永不提交（用户看到的"东西全做完了就是不交"）。
     */
    _readRichEditorValue: function (el) {
      if (!el || !el.querySelectorAll) return '';
      var frames = [];
      try { frames = Array.from(el.querySelectorAll('iframe')); } catch (e) { return ''; }
      for (var i = 0; i < frames.length; i++) {
        try {
          var body = frames[i].contentDocument && frames[i].contentDocument.body;
          if (!body) continue;
          var text = textOf(body);
          if (text) return text;
        } catch (e2) {}
      }
      return '';
    },

    /**
     * 「文字答题控件」= 用户能打字的那种框：textarea、非隐藏的 input、contenteditable 区块。
     *
     * 刻意**不包含** `input[type="hidden"]` —— 那是平台的提交字段，不是答题框。
     * 把隐藏域当「已填写」，正是「答题框完全空着、审计却报有值、卷子直接交出去」的根。
     */
    _isAnswerTextControl: function (node) {
      if (!node || !node.tagName) return false;
      var tag = String(node.tagName).toLowerCase();
      if (tag === 'textarea') return true;
      if (tag === 'input') {
        var type = '';
        try { type = String(node.getAttribute('type') || node.type || 'text').toLowerCase(); } catch (e) { return false; }
        return type === '' || type === 'text' || type === 'search' || type === 'number' || type === 'email' || type === 'tel';
      }
      if (tag === 'iframe' || tag === 'body' || tag === 'html') return false;
      var ce = '';
      try { ce = String(node.getAttribute && node.getAttribute('contenteditable') || '').toLowerCase(); } catch (e2) { return false; }
      return ce === 'true' || ce === '';
    },

    /** 答案文本 → 富文本里的 HTML。转义是必需的：答案里的 `<` 不许被当成标签注进页面。 */
    _answerToHtml: function (value) {
      var esc = function (line) {
        return String(line == null ? '' : line)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      };
      // UEditor 会把单个 <p> 里的 `\n`/`<br>` 归一成空白；每一步单独一个 <p> 才会真断行。
      var lines = String(value == null ? '' : value).replace(/\r\n/g, '\n').split('\n');
      if (lines.length <= 1) return '<p>' + esc(lines[0] || '') + '</p>';
      return lines.map(function (line) { return line ? '<p>' + esc(line) + '</p>' : '<p><br></p>'; }).join('');
    },

    /**
     * 往一个文字答题控件里写文本。走原型 setter —— React/Vue 受控组件不认裸赋值，
     * 只写 `.value` 时框里看着有字、组件状态里却是空的。
     */
    _writeAnswerText: function (node, value) {
      try {
        var tag = String(node.tagName || '').toLowerCase();
        // 学习通填空题的每个空常是 UEditor：底层 textarea 只是它的影子域，页面显示与提交读的是
        // UE 实例的正文。只写 textarea 会“看起来写了、框里却空着”，提交时又被 UE 序列化回空。
        var ueKey = String(node.id || node.name || '');
        var ueEditor = null;
        try {
          if (ueKey && window.UE && window.UE.instants) {
            var ueInstants = window.UE.instants;
            ueEditor = ueInstants[ueKey] || null;
            if (!ueEditor) {
              // 现场 UEditor 实例的桶键是 `ueditorInstant1…`，textarea 的 id 才是
              // `answerEditor…`；必须按编辑器自己的 key/id 找，不能拿桶键当编辑器名。
              for (var ueName in ueInstants) {
                var ueCand = ueInstants[ueName];
                if (String((ueCand && (ueCand.key || ueCand.id)) || '') === ueKey) {
                  ueEditor = ueCand;
                  break;
                }
              }
            }
          }
        } catch (eUe) { ueEditor = null; }
        if (ueEditor && typeof ueEditor.setContent === 'function') {
          try {
            ueEditor.setContent(this._answerToHtml(value));
            if (typeof ueEditor.sync === 'function') ueEditor.sync();
          } catch (eSet) {}
        }
        if (tag === 'input' || tag === 'textarea') {
          var proto = tag === 'input' ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype;
          var setter = Object.getOwnPropertyDescriptor(proto, 'value');
          if (setter && setter.set) setter.set.call(node, value);
          else node.value = value;
        } else {
          node.innerHTML = this._answerToHtml(value);
        }
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch (e) {
        return false;
      }
    },

    /**
     * 这道题**看得见**的文字答题控件，按可靠度依次找：
     *   ① 题目容器内；
     *   ② 容器里一个都没有 → 按平台约定取 `#answer{qid}`（前提是它是能打字的框，不是隐藏域）；
     *   ③ 还没有 → 向上最多 3 层再找，**只在那一层恰好只有一个候选时**才认。
     *
     * ③ 还没有 → 向上最多 3 层再找，**只在那一层恰好只有一个候选时**才认。
     *
     * ③ 的存在是因为抠题容器有时只圈到题干、答题框渲染在它外面 ——
     * 那种形状下旧实现一个控件都找不到，于是只写进隐藏域。
     * ③ 的两条限制都不能省：向上找到的框可能是**别的一道题**的，
     * 写错框比不写更糟（会把隔壁题的答案覆盖掉）。所以
     *   · 某一层里能数出 ≥2 个题目容器 → 这一层已经在装"隔壁题"，立刻停；
     *   · 只在那一层恰好只有一个候选时才收，且候选的 qid 必须对得上（它自己没有 qid 才算中性）。
     */
    _collectAnswerEditableNodes: function (el) {
      var found = [];
      if (!el || !el.querySelectorAll) return found;
      var self = this;
      var collect = function (scope) {
        var out = [];
        var nodes;
        try { nodes = Array.prototype.slice.call(scope.querySelectorAll('input, textarea, [contenteditable]')); } catch (e) { return out; }
        for (var i = 0; i < nodes.length; i++) {
          if (self._isAnswerTextControl(nodes[i])) out.push(nodes[i]);
        }
        return out;
      };

      found = collect(el);
      if (found.length) return found;

      var qid = '';
      try { qid = String(this._getQuestionIdFromElement(el) || ''); } catch (eQ) {}
      var doc = el.ownerDocument || document;
      try {
        var byId = qid && doc && doc.getElementById ? doc.getElementById('answer' + qid) : null;
        if (this._isAnswerTextControl(byId)) return [byId];
      } catch (eId) {}

      var depth = 0;
      var parent = el.parentElement;
      while (parent && depth++ < 3) {
        try {
          // 这一层已经装着好几道题 → 再往上的框归属说不清，停
          if (parent.querySelectorAll(this._quizDetectorSelector).length > 1) break;
        } catch (eScope) { break; }
        var candidates = collect(parent);
        if (qid) {
          candidates = candidates.filter(function (node) {
            var nodeQid = '';
            try { nodeQid = String(self._getQuestionIdFromElement(node) || ''); } catch (eN) {}
            return !nodeQid || nodeQid === qid;
          });
        }
        if (candidates.length === 1) return candidates;
        parent = parent.parentElement;
      }
      return found;
    },

    /**
     * 只读**文字答题控件**里的内容（多空用 `|||` 连，与填答侧的约定一致），
     * 外加富文本 iframe 正文。
     *
     * 与 `_getQuizQuestionFilledValue` 的分工：那边**隐藏域优先**（平台提交读的是它），
     * 这里刻意不看隐藏域 —— 「只有隐藏域有值」正是用户看到「答题框空着」的那种形状，
     * 提交前的审计拿它和 withValue 对比就能把这一条钉死在日志里。
     */
    _readVisibleAnswerText: function (el) {
      if (!el) return '';
      var parts = [];
      var nodes = this._collectAnswerEditableNodes(el);
      for (var i = 0; i < nodes.length; i++) {
        var tag = String(nodes[i].tagName || '').toLowerCase();
        var one = '';
        try {
          one = (tag === 'input' || tag === 'textarea') ? String(nodes[i].value || '') : textOf(nodes[i]);
        } catch (e) { one = ''; }
        one = String(one || '').trim();
        if (one) parts.push(one);
      }
      if (!parts.length) {
        var rich = this._readRichEditorValue(el);
        if (rich) parts.push(String(rich).trim());
      }
      return parts.join('|||');
    },

    /**
     * 文字题一个可见答题框都没写到的现场快照（同一个元素只记一次）。
     *
     * 形状抄 `_applyChoiceAnswer` 里那条同族日志：有了 tag/cls/各类控件的计数，
     * 下一次直接照着补选择器，不用再靠猜。`answerLen` 用来区分
     * 「模型给的答案是空的」和「答案非空但我们找不到框」。
     */
    _logMissingAnswerBox: function (el, type, answer) {
      if (!el || el._omNoBoxDiagAt) return;
      try {
        el._omNoBoxDiagAt = Date.now();
        var countIn = function (sel) {
          try { return el.querySelectorAll(sel).length; } catch (e) { return -1; }
        };
        var qid = '';
        try { qid = String(this._getQuestionIdFromElement(el) || ''); } catch (eQ) {}
        var doc = el.ownerDocument || document;
        emitRuntimeLog('warn', 'quiz fill: no visible answer box in question', {
          type: type,
          qid: qid,
          title: textOf(el).replace(/\s+/g, ' ').slice(0, 30),
          tag: String(el.tagName || '').toLowerCase(),
          cls: String(el.className || '').slice(0, 60),
          textarea: countIn('textarea'),
          textInput: countIn('input[type="text"], input:not([type])'),
          editable: countIn('[contenteditable]'),
          iframe: countIn('iframe'),
          answerFieldIsVisibleBox: this._isAnswerTextControl(qid && doc && doc.getElementById ? doc.getElementById('answer' + qid) : null),
          answerLen: String(answer == null ? '' : answer).length,
          html: String(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 220)
        });
      } catch (e) {}
    },


    /**
     * 这道选择题**在页面上看得出选中吗** —— 用户眼睛能看到的证据才算。
     *
     * 存在的理由（2026-11-10 真实日志）：一份卷子审计写着
     * `quiz fill audit ok {"checkedInDom":5,"choice":5,"missing":[]}`，
     * 可用户看到的是**单选题一题也是空着的**。审计与用户看到的是两件事：
     * 旧审计写的是 `querySelector('input:checked, .cur, .selected, …')` ——
     * `input:checked` 命中一个 `display:none` 的原生控件、`.cur` 命中页面自己的
     * 当前章节高亮，都算"选中"。把"看不见"当"已答"，就会拿着白卷交卷。
     *
     * 三档证据，任一命中且**那个元素真的可见**才算数：
     *   ① 我们或站点打的选中 class（`check_answer` / `check_answer_dx` —— 站点的 CSS 真的会画出来）
     *   ② 勾选中的原生控件本身是可见的（`display:none` 的原生 radio 不算）
     *   ③ 站点自己的选中类（`.cur` / `.selected` / `.active`）
     *
     * ⚠️ **`aria-checked` 故意不算证据**。它是我们自己在 `_clickOptionItem` 里
     * 只要有 qid 就给文本项加上的（`item.setAttribute('aria-checked','true')`），
     * 页面没有任何 CSS 因为它而变样。拿它当"看得见"就是**自己给自己开的证明**：
     * 现场那道「隐藏域有值、input 已勾上、屏幕上什么都没有」的单选会被判成已答
     * —— 正是这个函数要抓出来的东西。
     *
     * ⚠️ 返回 false **不会**拦住交卷 —— 与批次 6 那条"只提醒不拦"的取舍一致：
     * 拦住就会回到「整卷永远不交」那个老 bug。它只负责让日志不再自证清白。
     */
    _hasVisibleChoiceSelection: function (el) {
      if (!el || !el.querySelectorAll) return false;
      var nodes = [];
      try {
        nodes = Array.from(el.querySelectorAll('[class*="check_answer"], .cur, .selected, .active'));
      } catch (e) { return false; }
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i] === el) continue;
        if (visible(nodes[i])) return true;
      }
      try {
        var inputs = Array.from(el.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
        for (var k = 0; k < inputs.length; k++) {
          if (inputs[k].checked && visible(inputs[k])) return true;
        }
      } catch (e2) {}
      return false;
    },


    /**
     * 这道选择题**页面上看得见勾了几枚选项** —— 队列 #82 要的那把尺。
     *
     * 存在的理由：现场那份 15.3 章节测验的审计写的是
     * `quiz fill audit ok {"checkedInDom":4,"choice":4,"withValue":4}` ——
     * 它只能说"四道题都看得出答了"，**说不清单选那道勾了几枚**。
     * 于是「单选题被摊平成 3 个字母」这件事在盘上没有任何读数，只能靠猜。
     *
     * 只数两档**能认出是哪一枚选项**的证据，取较大者：
     *   ① 我们或站点打的选中 class（`[class*="check_answer"]`）且可见
     *   ② 原生 radio / checkbox 真的 checked **且自身可见**
     * ⚠️ `_hasVisibleChoiceSelection` 的第三档（`.cur` / `.selected` / `.active`）
     *    **故意不进计数**：那一档只能证"这里画了东西"，认不出它是不是一枚选项
     *    （页面自己的当前章节高亮就走这一档）—— 拿它数数会把 1 数成 3。
     *
     * 返回 `-1` = 两档都读不出（查询本身抛了）。**`-1` 与 `0` 是两件事**：
     * 0 是"看得见一个都没勾上"，-1 是"这一格我们没法说"（§2 #12）。
     */
    _countVisibleChoiceSelections: function (el) {
      if (!el || !el.querySelectorAll) return -1;
      var tiers = [];
      try {
        var marks = Array.from(el.querySelectorAll('[class*="check_answer"]'));
        var c1 = 0;
        for (var i = 0; i < marks.length; i++) {
          if (marks[i] === el) continue;
          if (visible(marks[i])) c1++;
        }
        tiers.push(c1);
      } catch (e1) {}
      try {
        var inputs = Array.from(el.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
        var c2 = 0;
        for (var k = 0; k < inputs.length; k++) {
          if (inputs[k].checked && visible(inputs[k])) c2++;
        }
        tiers.push(c2);
      } catch (e2) {}
      if (!tiers.length) return -1;
      var max = tiers[0];
      for (var t = 1; t < tiers.length; t++) if (tiers[t] > max) max = tiers[t];
      return max;
    },


    /**
     * 选择题「有值却看不见选中」的现场快照（同一个元素只记一次）。
     *
     * 与 `_logMissingAnswerBox` 同族，只是这次要抓的是**选项那一侧**的形状：
     * 徽标有没有、radio 藏在哪一列、文本与控件是不是分家 —— 有了这些计数
     * 和一小段 HTML，下一次直接照着补选择器，不用再靠猜。
     */
    _logMissingChoiceSelection: function (el, value) {
      if (!el || el._omNoCheckDiagAt) return;
      try {
        el._omNoCheckDiagAt = Date.now();
        var countIn = function (sel) {
          try { return el.querySelectorAll(sel).length; } catch (e) { return -1; }
        };
        var qid = '';
        try { qid = String(this._getQuestionIdFromElement(el) || ''); } catch (eQ) {}
        emitRuntimeLog('warn', 'quiz fill: no visible selection in question', {
          qid: qid,
          value: String(value == null ? '' : value).slice(0, 8),
          title: textOf(el).replace(/\s+/g, ' ').slice(0, 30),
          tag: String(el.tagName || '').toLowerCase(),
          cls: String(el.className || '').slice(0, 60),
          li: countIn('li'),
          label: countIn('label'),
          radio: countIn('input[type="radio"]'),
          checkbox: countIn('input[type="checkbox"]'),
          visibleRadio: countIn('input[type="radio"]:not([style*="none"])'),
          badge: countIn('.num_option, .num_option_dx'),
          markCls: countIn('[class*="check_answer"]'),
          html: String(el.outerHTML || '').replace(/\s+/g, ' ').slice(0, 220)
        });
      } catch (e) {}
    },


    _getQuizQuestionFilledValue: function (preferredDoc, question) {
      var doc = this._resolveQuizAnswerDocument(preferredDoc);
      if (!question || !question._element) return '';
      var qid = this._getQuestionIdFromElement(question._element);
      // qid 缺失不能直接判"没填"：新版结构卷子根本不带 #answer{qid}，
      // 平台读的就是可见控件本身。原来这里一 return '' 就整卷永远不提交。
      // 隐藏域优先（平台提交时读的就是它）。**两个文档都查一遍**：
      // 填答（`_fillTextarea` / `_fillText`）写的是 `el.ownerDocument`，
      // 而这里过去只用调用方给的 doc —— 题目与 preferredDoc 不同文档时
      // 就会"写进去、读不到"，判定与填答不对称。
      var hidden = null;
      var ownerDoc = question._element.ownerDocument || null;
      if (qid) {
        try { if (ownerDoc && ownerDoc.getElementById) hidden = ownerDoc.getElementById('answer' + qid); } catch (e0) {}
        try { if (!hidden && doc && doc.getElementById) hidden = doc.getElementById('answer' + qid); } catch (e1) {}
      }
      var hiddenValue = hidden ? String(hidden.value || '').trim() : '';
      // 隐藏域优先，但它为空时必须回退到可见控件：
      // 简答题走的是富文本编辑器，页面自身的 JS 未必把内容同步进隐藏域；
      // 只认隐藏域会导致"明明填了却判定未填写"，从而永远卡住不提交。
      if (hiddenValue) return hiddenValue;
      var visible = this._getQuizAnswerValue(question._element, qid);
      if (visible) return visible;
      // 最后是富文本正文：判定必须覆盖"填答能写到的每一处"。
      var richValue = this._readRichEditorValue(question._element);
      if (richValue) return richValue;
      // 再补一档「文字答题控件」：答题框渲染在题目容器之外、或是 contenteditable 编辑器时，
      // 上面几档全都读不到 —— 于是填了却判成未填，整卷永远不提交。
      // ⚠️ 只给文字题用：这一档比 `_getQuizAnswerValue` 松（按形状找框，不按 answer\d+ 的
      //    id 找），让选择题走它会把"容器里恰好有个带字的框"误判成已答、直接交白卷。
      var textishType = String(question.type || '');
      if (textishType === 'fill' || textishType === 'short') {
        var editText = this._readVisibleAnswerText(question._element);
        if (editText) return editText;
      }
      // 最后一档：可见控件自己的勾选态。**三条同时成立才算已填**，否则宁可判未填：
      //   ① 本题作用域内有 name/id 形如 answer\d+ 的控件 —— 说明平台按表单字段收答案；
      //   ② 勾选数符合题型：single/judge 恰好 1，multiple ≥1（单选出现两个勾选必须判未填）；
      //   ③ 取控件 value；空则按它在同组里的位置推字母 A/B/C…，绝不返回占位串。
      try {
        var boxes = Array.from(question._element.querySelectorAll('input[type="radio"], input[type="checkbox"]'));
        var identified = boxes.filter(function (box) {
          var key = String(box.getAttribute('name') || box.id || '');
          return /^answer\d+/i.test(key);
        });
        if (identified.length) {
          var pickedBoxes = identified.filter(function (box) { return !!box.checked; });
          var boxType = this._detectQuestionType(question._element);
          var expectOne = (boxType === 'single' || boxType === 'judge');
          if (pickedBoxes.length && (!expectOne || pickedBoxes.length === 1)) {
            var pickedBox = pickedBoxes[0];
            var pickedValue = String(pickedBox.value || pickedBox.getAttribute('value') || '').trim();
            if (!pickedValue) {
              var boxOrder = identified.indexOf(pickedBox);
              pickedValue = boxOrder >= 0 ? String.fromCharCode(65 + boxOrder) : '';
            }
            if (pickedValue) return pickedValue;
          }
        }
      } catch (ePick) {}
      return '';
    },


    _isQuizQuestionFilled: function (preferredDoc, question) {
      return !!this._getQuizQuestionFilledValue(preferredDoc, question);
    },


    _isQuizQuestionFilledWithKnownWrong: function (preferredDoc, question) {
      if (!question || !question._element) return false;
      var value = this._getQuizQuestionFilledValue(preferredDoc, question);
      if (!value) return false;
      var type = question.type || this._getQuestionTypeFromElement(question._element, this._getQuestionIdFromElement(question._element));
      var canonical = this._canonicalQuizAnswerForQuestion(value, type, question);
      var wrongSet = this._getKnownWrongCanonicalSet(question, type, preferredDoc);
      return !!(canonical && wrongSet.indexOf(canonical) !== -1);
    },


    _clearKnownWrongFilledQuizAnswers: function (questions, preferredDoc) {
      if (!questions || !questions.length) return 0;
      var cleared = 0;
      for (var i = 0; i < questions.length; i++) {
        if (this._getConfirmedCachedQuizAnswer(questions[i], preferredDoc)) continue;
        // "放弃折腾"的题例外：它填的就是本地猜的答案，很可能仍在错答记录里。
        // 把它清掉 = 表单缺一道 = `_areQuizAnswersFilled` 为假 = 永远不提交，
        // 那就正好回到了我们要消除的"卡住"。
        if (this._isQuizQuestionBestEffort(questions[i], preferredDoc)) continue;
        if (!this._isQuizQuestionFilledWithKnownWrong(preferredDoc, questions[i])) continue;
        var qid = this._getQuestionIdFromElement(questions[i]._element);
        emitRuntimeLog('warn', 'clear known wrong filled answer', { qid: qid || '', index: questions[i].index });
        this._clearQuizQuestionAnswer(questions[i]);
        this._unmarkQuizQuestionAnsweredThisRun(questions[i]);
        cleared++;
      }
      return cleared;
    },


    _areQuizAnswersFilled: function (preferredDoc, questions, options) {
      var doc = this._resolveQuizAnswerDocument(preferredDoc);
      if (!doc) return false;
      var requireThisRun = !!(options && options.requireThisRun);
      for (var i = 0; i < questions.length; i++) {
        var question = questions[i];
        var qid = question && question._element ? this._getQuestionIdFromElement(question._element) : '';
        // qid 只用于日志：新版结构卷子没有 #answer{qid}，不能拿它当"没填"的判据。
        var value = this._getQuizQuestionFilledValue(preferredDoc, question);
        console.log('[Omitone] answer field', qid, 'value=', value);
        if (!value) return false;
        if (requireThisRun && !this._wasQuizQuestionAnsweredThisRun(question)) {
          emitRuntimeLog('warn', 'quiz answer value is stale, block submit', { qid: qid });
          return false;
        }
      }
      return true;
    },


    _findButtonByText: function (targets) {
      var texts = Array.isArray(targets) ? targets : [targets];
      var found = null;

      this._walkDocuments(function (doc) {
        var buttons = doc.querySelectorAll('button, a, input[type="button"], input[type="submit"], .btn, [class*="submit"], [class*="confirm"]');
        for (var i = 0; i < buttons.length; i++) {
          var label = String((buttons[i].textContent || buttons[i].value || '')).trim();
          if (!label) continue;
          for (var j = 0; j < texts.length; j++) {
            if (label.indexOf(texts[j]) !== -1) {
              found = buttons[i];
              return true;
            }
          }
        }
        return false;
      });

      return found;
    },


    /**
     * 与 _resolveQuizAnswerDocument 完全相同 —— 答题域和提交域本来就是同一个文档。
     * 保留这个名字是因为调用点很多、语义更清楚；实现上只做转发，
     * 避免两处逻辑各自演化（历史上它们就因为重复实现而分别踩过同一个坑）。
     */
    _resolveQuizSubmitDocument: function (preferredDoc) {
      return this._resolveQuizAnswerDocument(preferredDoc);
    },


    _shouldAutoSubmitQuiz: function (preferredDoc) {
      var submitDoc = this._resolveQuizSubmitDocument(preferredDoc);
      if (!submitDoc) return false;

      try {
        var quizWindow = submitDoc.defaultView || submitDoc.parentWindow;
        if (quizWindow && (typeof quizWindow.btnBlueSubmit === 'function' || typeof quizWindow.submitCheckTimes === 'function')) {
          return true;
        }
      } catch (e) {}

      var title = this._getCurrentTitle();
      if (title.indexOf('章节测验') !== -1) return true;
      return !!submitDoc.querySelector('.btnSubmit, .bluebtn, .workBtnIndex, #form1');
    },

    /**
     * 「这一页为什么没资格自动交卷」—— 给 `auto submit skipped` 那一条出处，⛔ 只说"跳过了"。
     * 判据与 `_shouldAutoSubmitQuiz` 逐条对齐（同一份文档、同一串选择器），所以它不会给出相反的结论；
     * 真出现相反结论时它返回 `unknown`，那一格单独说话（AGENTS §2 #12）。
     */
    _whyAutoSubmitBlocked: function (preferredDoc) {
      var submitDoc = this._resolveQuizSubmitDocument(preferredDoc);
      if (!submitDoc) return 'no-submit-doc';
      try {
        var quizWindow = submitDoc.defaultView || submitDoc.parentWindow;
        if (quizWindow && (typeof quizWindow.btnBlueSubmit === 'function' || typeof quizWindow.submitCheckTimes === 'function')) return '';
      } catch (e) { return 'window-unreadable'; }
      if (String(this._getCurrentTitle() || '').indexOf('章节测验') !== -1) return '';
      return submitDoc.querySelector('.btnSubmit, .bluebtn, .workBtnIndex, #form1') ? '' : 'no-submit-hooks';
    },

    /**
     * 乱选交卷前的复核窗口现在还活着吗 —— 全仓**唯一**一枚对外可读的窗口谓词。
     * 为什么必须有：判据原先只住在 `_maybeSubmitQuiz` 里面（三个读点都在同一段），
     * 于是「按住这一节」与「停止空转」那两条离开的路径**都不知道有窗口这回事**，
     * 现场就只剩一句「到点没交卷、日志里什么都没有」—— 那一格是读不出，不是没发生（AGENTS §2 #20）。
     * 返回 `state`：`none`（没窗口）／`waiting`（还在等用户）／`elapsed`（到点了没人驱动交卷）／`unreadable`（账读不出，单独占一格）。
     */
    _quizReviewWindowLive: function (now) {
      var until = Number(this._quizReviewUntil);
      if (!isFinite(until)) return { state: 'unreadable', remainingMs: -1, key: '' };
      if (until === 0) return { state: 'none', remainingMs: 0, key: '' };
      var t = (typeof now === 'number' && isFinite(now)) ? now : Date.now();
      var rawKey = this._quizReviewPaperKey;
      return {
        state: t < until ? 'waiting' : 'elapsed',
        remainingMs: Math.max(0, until - t),
        overdueMs: Math.max(0, t - until),
        armedSec: Number(this._quizReviewArmedSec) || 0,
        key: rawKey == null ? '' : String(rawKey).slice(0, 60)
      };
    },

    // 「多空没填满」最多按第几回，过了这一回交卷照走。⚠️ 断言从源码把这个数读回来比，不许在测试里写死。
    _QUIZ_PARTIAL_HOLD_MAX: 3,

    /**
     * 「一题多空没填满」这一族的交卷闸：**有界按住，不是永久拦**。
     * 交回 true = 放行交卷，false = 这一回先按住。
     *
     * 旧写法是永久 `return false`，且只在换键那一次说话 —— 于是「正常答题却无法交卷」可以一直成立，
     * 日志里只有一条 warn，看起来像「扩展在跑就是不交卷」（燃眉之急 #92）。
     * 多空没填满最多丢那几空的分数，整卷不交是 0 分（AGENTS §2 #14「不许停在'决定不做'」）。
     * 单独成一个方法：`_maybeSubmitQuiz` 前面那一串闸任一不过就轮不到这一格，集成层要能直接驱动它。
     */
    _quizPartialAllowsSubmit: function (currentKey, partial) {
      // ⚠️ 数组要先判再 `join`：`String([3])` 出来是字符串 `"3"`，它没有 `.join` ——
      // 写成 `String(partial || []).join(',')` 会在**每一次按住**当场抛 TypeError，
      // 而调用点在 `_maybeSubmitQuiz` 里，抛出去就是「连交卷那段代码都不执行」，比原来更坏。
      var partialKey = String(currentKey || '') + '|' +
        (Array.isArray(partial) ? partial.join(',') : String(partial == null ? '' : partial));
      var partialSame = this._quizPartialBlockedKey === partialKey;
      var partialHolds = partialSame ? (Number(this._quizPartialHoldCount) || 0) + 1 : 1;
      this._quizPartialBlockedKey = partialKey;
      this._quizPartialHoldCount = partialHolds;
      var partialMax = Number(this._QUIZ_PARTIAL_HOLD_MAX) || 3;
      if (partialHolds <= partialMax) {
        // 第一回与「最后一次拦」各说一句 —— 中间那几回不说话，但账一直在长（§2 #7 跳过要可数、可恢复）。
        if (partialHolds === 1 || partialHolds === partialMax) {
          emitRuntimeLog('warn', 'block quiz submit because multi-blank answer left blanks', {
            partial: partial, holds: partialHolds, max: partialMax, key: currentKey
          });
        }
        return false;
      }
      emitRuntimeLog('warn', 'quiz submitted with blank boxes left', {
        partial: partial, holds: partialHolds, key: currentKey
      });
      return true;
    },

    /**
     * 提交前审计：**「读得到值」不等于「页面上真的答了」**。
     *
     * 实测（2026-11-10）两类，各自的数不一样：
     *   · 单选题：隐藏域/控件值写进去了，自定义控件的选中态没生效
     *     → 看 checkedInDom 与 choice 的差（选中态的判据是 `_hasVisibleChoiceSelection`，
     *       **不可见的** `input:checked` 与页面自带的 `.cur` 高亮都不算，批次 7 换的）；
     *   · 填空/简答（长题）：**只有隐藏域有值，答题框完全空着** ——
     *     旧审计对文字题直接 continue，于是日志写着 ok、卷子却交了白框
     *     → 看 textVisible 与 text 的差（textHidden 里是题号）。
     *
     * ⚠️ 这两条各自都有一段"现场快照"日志配套：`quiz fill: no visible selection in question`
     * 与 `quiz fill: no visible answer box in question` —— 光知道"5 题里 3 题没看得见"
     * 定位不了形状，得把那一题的 DOM 计数与一小段 HTML 抄出来才能接着修。
     *
     * 单独成一个方法（而不是inline在 `_maybeSubmitQuiz` 里）是为了能被 e2e 直接驱动：
     * 那一串闸（自动提交开关、提交次数上限、ready 状态）任一不过就轮不到审计，
     * 而这两个数会不会分开，恰恰是只能在闸里看到的。
     *
     * ⚠️ 本方法**自己不拦**：把"框里没字"升级成拦住提交，就会回到「整卷永远不交」那个老 bug。
     * 唯一的例外在调用方那一侧（`_quizPartialAllowsSubmit`），且只对 `partial` 这一格、
     * 只按 `_QUIZ_PARTIAL_HOLD_MAX` 回（`text` / `checkedInDom` 那两族永远只报不拦）。
     */
    _auditQuizFillBeforeSubmit: function (submitQuestions, preferredDoc) {
      if (!submitQuestions || !submitQuestions.length) return null;
      var auditValue = 0;
      var auditChoice = 0;
      var auditChecked = 0;
      var auditText = 0;
      var auditTextVisible = 0;
      var auditMissing = [];
      var auditTextHidden = [];
      var auditPartial = [];
      // 队列 #82：这道题看得见勾了几枚（`题号:枚数`，-1 = 读不出）。
      var auditTicked = [];
      var auditOverTick = [];
      var auditTickKnown = 0;
      var auditTickUnknown = 0;
      for (var ai = 0; ai < submitQuestions.length; ai++) {
        var aq = submitQuestions[ai];
        var aEl = aq && aq._element;
        if (!aEl) continue;
        var aHasValue = false;
        try { aHasValue = !!this._getQuizQuestionFilledValue(preferredDoc, aq); } catch (eV) {}
        if (!aHasValue) continue;
        auditValue++;
        var aType = String((aq && aq.type) || '');
        if (!aType) {
          // 题号没带 type 时按 DOM 再判一次 —— 判不准就宁可当文字题，
          // 那样只会多问一句「框里真有字吗」，不会漏报。
          try { aType = String(this._detectQuestionType(aEl) || ''); } catch (eD) {}
        }
        if (aType !== 'single' && aType !== 'multiple' && aType !== 'judge') {
          // 文字题不看选中态，看的是**答题框里到底有没有字**（隐藏域不算）。
          // ⚠️ 只有这一条能抓住「长题不答却交了」—— withValue 对它是恒真的。
          auditText++;
          var aTextVisible = false;
          var aNodes = [];
          try { aNodes = this._collectAnswerEditableNodes(aEl) || []; } catch (eNodes) { aNodes = []; }
          // ⚠️ 下面那一闸的原意是「每一只**可见**框」，旧代码数的却是**全部**节点。
          // 填空题的 UEditor 底下还挂一只**影子 textarea**（设计如此：UE 只在提交时把正文
          // 序列化进去，平时它恒为空），`_isAnswerTextControl` 对 `textarea` 无条件放行 ——
          // 于是「一道」填空/简答被认成「多空没填满」，交卷被永久按住，
          // 用户看到的就是「正常答题却无法交卷」（燃眉之急 #92）。
          var aVisNodes = [];
          for (var av = 0; av < aNodes.length; av++) {
            var aNodeShown = false;
            try { aNodeShown = !!visible(aNodes[av]); } catch (eVis) { aNodeShown = false; }
            if (aNodeShown) aVisNodes.push(aNodes[av]);
          }
          if (aVisNodes.length > 1) {
            // 一题多空：整题"有字"不够，必须**每一只可见框**都有字。
            // 旧审计只看整题的非空拼接，四个空里只写了一个也会报 ok（现场用户看到的就是空格）。
            var emptyBoxes = 0;
            for (var an = 0; an < aVisNodes.length; an++) {
              var oneText = '';
              try {
                var nodeTag = String(aVisNodes[an].tagName || '').toLowerCase();
                oneText = (nodeTag === 'input' || nodeTag === 'textarea')
                  ? String(aVisNodes[an].value || '')
                  : String(aVisNodes[an].innerText || aVisNodes[an].textContent || '');
              } catch (eOne) { oneText = ''; }
              if (!oneText.trim()) emptyBoxes++;
            }
            aTextVisible = emptyBoxes === 0;
            if (emptyBoxes > 0) auditPartial.push(aq.index != null ? aq.index : ai);
          } else {
            try { aTextVisible = !!String(this._readVisibleAnswerText(aEl) || '').trim(); } catch (eT) {}
          }
          if (aTextVisible) auditTextVisible++;
          else auditTextHidden.push(aq.index != null ? aq.index : ai);
          continue;
        }
        auditChoice++;
        // ⚠️ 这里**不能**再用一个宽松选择器自证清白（批次 6 那一轮的教训在选择题侧重演）：
        // 旧写法在整个文档里找 `input:checked, .cur, .selected` —— 前者能命中一个
        // `display:none` 的原生控件，后三者能命中页面自己的当前章节高亮，
        // 都不等于"用户看得见这道题答了"。判据换成 `_hasVisibleChoiceSelection`：
        // **只在这道题的容器里**找，且三档证据都要那个元素**真的可见**才算
        // （`aria-checked` 是我们自己写上去的，页面不会因此画出任何东西，故不算）。
        var aChecked = false;
        try { aChecked = this._hasVisibleChoiceSelection(aEl); } catch (eC) {}
        // 队列 #82 要的那把新尺：**这道题看得见勾了几枚**。
        // 旧审计只说"4 题都看得出答了"，于是「单选被摊平成 3 个字母」在盘上零读数 ——
        // 现场那份卷子只有 `remember submitted quiz answers {count:4}`，对不上任何"几枚"。
        // ⚠️ 只记账不拦提交：这一格是取证，把它接进 `auditBad` 之外的任何出口都是新增行为。
        var aTicked = -1;
        try { aTicked = this._countVisibleChoiceSelections(aEl); } catch (eTK) { aTicked = -1; }
        auditTicked.push((aq.index != null ? aq.index : ai) + ':' + aTicked);
        if (aTicked >= 0) auditTickKnown++;
        else auditTickUnknown++;
        if ((aType === 'single' || aType === 'judge') && aTicked >= 2) {
          auditOverTick.push(aq.index != null ? aq.index : ai);
        }
        if (aChecked) auditChecked++;
        else {
          auditMissing.push(aq.index != null ? aq.index : ai);
          // 光报"5 题里 3 题看不见选中"没法定位形状 —— 把这一题的选项结构抄一份进日志
          this._logMissingChoiceSelection(aEl, aHasValue);
        }
      }
      var auditBad = auditChecked < auditChoice || auditTextVisible < auditText || auditOverTick.length > 0;
      var auditLabel = auditPartial.length
        ? 'quiz fill audit: text answer leaves blank boxes'
        : (auditTextVisible < auditText
          ? 'quiz fill audit: text answer not in a visible box'
          : (auditChecked < auditChoice
            ? 'quiz fill audit: value without visible selection'
            : (auditOverTick.length ? 'quiz fill audit: single choice holds multiple options' : 'quiz fill audit ok')));
      var meta = {
        total: submitQuestions.length,
        withValue: auditValue,
        choice: auditChoice,
        checkedInDom: auditChecked,
        text: auditText,
        textVisible: auditTextVisible,
        // 只报"4/5"没法定位是哪一题，下一次照样要人肉数 —— 把题号带上
        missing: auditMissing.slice(0, 8),
        textHidden: auditTextHidden.slice(0, 8),
        partial: auditPartial.slice(0, 8),
        // 队列 #82 那把新尺的三格。**overTick 单独占一格，`tickUnknown` 也单独占一格**：
        // 「数不出勾了几枚」不许读成「只勾了一枚」（§2 #12）—— 前者是取证失效，后者才是卷子没问题。
        ticked: auditTicked.slice(0, 8),
        overTick: auditOverTick.slice(0, 8),
        tickKnown: auditTickKnown,
        tickUnknown: auditTickUnknown
      };
      emitRuntimeLog(auditBad ? 'warn' : 'info', auditLabel, meta);
      return { label: auditLabel, level: auditBad ? 'warn' : 'info', meta: meta };
    },


    _maybeSubmitQuiz: function (preferredDoc, questions) {
      var submitQuestions = questions || this._quizCurrentQuestions;
      var questionDoc = this._getQuizDocumentFromQuestions(submitQuestions);
      var effectiveDoc = preferredDoc || questionDoc || null;
      if (!this._shouldAutoSubmitQuiz(effectiveDoc)) {
        console.log('[Omitone] auto submit skipped');
        var blocked = this._whyAutoSubmitBlocked(effectiveDoc);
        var blockedKey = 'skip|' + String(blocked || 'unknown');
        if (!this._quizSubmitLogSeen || !this._quizSubmitLogSeen[blockedKey]) {
          if (!this._quizSubmitLogSeen) this._quizSubmitLogSeen = {};
          this._quizSubmitLogSeen[blockedKey] = 1;
          emitRuntimeLog('warn', 'auto submit skipped', {
            reason: blocked || 'unknown',
            key: String(this._getQuizWorkKey(effectiveDoc) || '').slice(0, 60),
            hint: '这一页没有可交卷的入口（不是"答完了不交"）；若题面已经渲染，多半是文档取错了那一格'
          });
        }
        return false;
      }
      var submitDoc = this._resolveQuizSubmitDocument(effectiveDoc);
      var currentKey = this._getQuizWorkKey(effectiveDoc || submitDoc);
      if (this._shouldSkipQuizBySubmitAttempts(effectiveDoc || submitDoc)) {
        return this._forceSkipQuizAfterMaxAttempts(effectiveDoc || submitDoc);
      }
      if (submitQuestions && this._clearKnownWrongFilledQuizAnswers(submitQuestions, effectiveDoc || submitDoc) > 0) {
        emitRuntimeLog('warn', 'block quiz submit because known wrong answers were cleared');
        this._quizAnswered = false;
        this._quizReadyToSubmit = false;
        this._quizReadyWorkKey = '';
        return false;
      }
      if (submitQuestions && !this._areQuizAnswersFilled(effectiveDoc || submitDoc, submitQuestions, { requireThisRun: true })) {
        emitRuntimeLog('warn', 'block quiz submit because answers are not ready');
        this._quizAnswered = false;
        this._quizReadyToSubmit = false;
        this._quizReadyWorkKey = '';
        return false;
      }

      var fillAudit = this._auditQuizFillBeforeSubmit(submitQuestions, effectiveDoc || submitDoc);
      if (fillAudit && fillAudit.meta && fillAudit.meta.partial && fillAudit.meta.partial.length) {
        // 有界按住（`_QUIZ_PARTIAL_HOLD_MAX`）：账与说话都在 `_quizPartialAllowsSubmit` 那一格里，
        // 这里只吃它的结论 —— 现场表现过「正常答题却无法交卷」，永久拦是错的（燃眉之急 #92）。
        if (!this._quizPartialAllowsSubmit(currentKey, fillAudit.meta.partial)) return false;
      }

      if (!this._quizReadyToSubmit || (this._quizReadyWorkKey && this._quizReadyWorkKey !== currentKey)) {
        emitRuntimeLog('warn', 'block quiz submit without ready state', { key: currentKey });
        this._quizAnswered = false;
        return false;
      }
      // ===== 乱选交卷前的「可设置检查窗口」（2026-11-12，用户直接提出）=====
      //
      // 原话：「关于乱答最好留一个可设置的窗口，别直接默认『不会』然后就提交还不能修改啊，
      // 这太诡异了」。乱选的答案是**猜的**，而交卷不可逆 —— 填完立刻交，
      // 用户看到的第一个事实永远是「想改也改不了了」。所以这里按配置停一下手：
      //   · `randomAnswerReviewSec > 0`：arm 一个窗口，窗口内每次被调到都只等不点，
      //     到点那一次才真的交（这期间 `_quizAnswered` 已经是 true，
      //     `_handleQuiz` 开头会直接 return，不会把用户刚改的答案又随机冲掉）；
      //   · `randomAnswerReviewSec === 0`：完全不自动交卷，停在「等你检查后自己交」，
      //     每 10 秒一条日志说清怎么恢复（静默按住用户的卷子是本仓库最不能接受的一类）。
      // ⚠️ 窗口必须记住「是为哪一份卷子 arm 的」：这里被 OCS 循环**每秒**调到，
      //   没有卷子键就会每一秒重数一遍，窗口永远走不完（同族坑见 `_quizGarbledRoundAt`）。
      //   `_quizReviewUntil === 0` 是「这份卷子正停在等用户」的记号 ——
      //   所以用户把设置从 0 调回大于 0 时，这里会**重新 arm**，不会一升设置就立刻交卷。
      // ⚠️ 两种状态**各按卷子键只打一条日志**：这条每秒被调到，只按时间节流仍会把日志刷满，
      //   而完全静默又让人不知道插件在等什么。
      if (this._isRandomAnswerMode()) {
        var reviewSec = Number(this.configs && this.configs.randomAnswerReviewSec);
        if (!isFinite(reviewSec)) reviewSec = 30;
        var reviewKey = String(this._getQuizWorkKey(effectiveDoc || submitDoc) || '');
        var reviewNow = Date.now();
        if (reviewSec <= 0) {
          if (this._quizReviewPaperKey !== reviewKey || this._quizReviewUntil !== 0) {
            this._quizReviewPaperKey = reviewKey;
            this._quizReviewUntil = 0;
            emitRuntimeLog('info', 'quiz held for manual review', {
              key: reviewKey.slice(0, 60),
              hint: '乱选已把整卷填满，按设置停在「不自动交卷」：检查完自己点提交即可；' +
                '想让它自己交，把设置「乱选交卷前留几秒检查」改成大于 0'
            });
          }
          return false;
        }
        if (this._quizReviewPaperKey !== reviewKey || this._quizReviewUntil === 0) {
          this._quizReviewPaperKey = reviewKey;
          this._quizReviewUntil = reviewNow + reviewSec * 1000;
          this._quizReviewArmedSec = reviewSec;
          emitRuntimeLog('info', 'quiz review window armed before submit', {
            seconds: reviewSec,
            key: reviewKey.slice(0, 60),
            hint: '乱选填完了整卷，' + reviewSec + ' 秒内可以自己改，到点自动交卷（交卷不可逆）'
          });
          return false;
        }
        if (reviewNow < this._quizReviewUntil) return false;
        emitRuntimeLog('info', 'quiz review window elapsed, submitting', {
          key: reviewKey.slice(0, 60),
          armedSec: Number(this._quizReviewArmedSec) || 0,
          overdueMs: reviewNow - this._quizReviewUntil
        });
        this._quizReviewPaperKey = '';
        this._quizReviewUntil = 0;
        this._quizReviewArmedSec = 0;
      }

      if (submitQuestions) {
        this._rememberSubmittedQuizAnswers(submitQuestions, effectiveDoc || submitDoc);
      }
      var now = Date.now();
      var reviewKeyForLog = String(this._getQuizWorkKey(effectiveDoc || submitDoc) || '');
      // 平台刚说过“提交失败”：30 秒内不再原样重交，先交给 hold/观察；
      // 窗口过后仍由原有 20/2 次预算与停滞放手接管（不新增永久跳过）。
      // 这三道闸原先是**静默** `return true`：调用方拿到 true 就当"这一拍handled"，
      // 于是日志里既没有"交了"也没有"没交"，只剩用户数出来的 5 分钟空转（#318 现场）——
      // 静音≠忘记（AGENTS §2 #16），但这条每秒被调到，所以按「家族|gate|卷子键」只打一次。
      var deferGate = '';
      if (typeof this._quizSubmitRejectedBlocksRetry === 'function' &&
          this._quizSubmitRejectedBlocksRetry(now, effectiveDoc || submitDoc)) deferGate = 'rejected-30s';
      else if (this._quizSubmitPending) deferGate = 'pending';
      else if (this._quizLastSubmitAttemptAt && now - this._quizLastSubmitAttemptAt < 3000) deferGate = 'throttle-3s';
      if (deferGate) {
        var deferKey = 'defer|' + deferGate + '|' + reviewKeyForLog;
        if (!this._quizSubmitLogSeen) this._quizSubmitLogSeen = {};
        if (!this._quizSubmitLogSeen[deferKey]) {
          this._quizSubmitLogSeen[deferKey] = 1;
          emitRuntimeLog('info', 'quiz submit deferred', {
            gate: deferGate,
            key: String(reviewKeyForLog || '').slice(0, 60),
            sinceLastMs: this._quizLastSubmitAttemptAt ? now - this._quizLastSubmitAttemptAt : -1
          });
        }
        return true;
      }

      var self = this;
      // 站点确认框不一定在 900ms 内长出来（现场 #popok 在 1.2s 后才可见）。
      // 两拍都先走真正的确认框识别，再退回按文字找按钮，避免只点一次、错过就永远 pending。
      var tryConfirm = function () {
        try {
          var dlg = self._checkSubmitConfirmDialog();
          if (dlg) {
            self._handleSubmitConfirmDialog(dlg);
            return true;
          }
        } catch (eDlg) {}
        var confirm = self._findButtonByText(['确认', '确定', '提交', '交卷']);
        if (confirm) {
          try { confirm.click(); return true; } catch (eBtn) {}
        }
        return false;
      };
      if (submitDoc) {
        try {
          var quizWindow = submitDoc.defaultView || submitDoc.parentWindow;
          if (quizWindow && typeof quizWindow.btnBlueSubmit === 'function') {
            console.log('[Omitone] call btnBlueSubmit()');
            emitRuntimeLog('info', 'quiz submit attempted', {
              via: 'btnBlueSubmit',
              key: String(this._getQuizWorkKey(effectiveDoc || submitDoc) || '').slice(0, 60),
              questions: submitQuestions ? submitQuestions.length : -1
            });
            // 先把「平台会提交什么」打出来 —— 失败原因排查全靠它
            this._logSubmitPayload(submitQuestions, effectiveDoc || submitDoc);
            this._markQuizSubmitPending(effectiveDoc || submitDoc, 'btnBlueSubmit');
            setTimeout(function () {
              try { quizWindow.btnBlueSubmit(); } catch (e) {
                console.error('[Omitone] btnBlueSubmit failed', e);
                emitRuntimeLog('error', 'quiz submit call threw', { msg: String((e && e.message) || e).slice(0, 160) });
              }
            }, 300);

            setTimeout(tryConfirm, 1200);
            setTimeout(tryConfirm, 2600);
            return true;
          }
        } catch (directErr) {
          console.error('[Omitone] direct quiz submit failed', directErr);
          emitRuntimeLog('error', 'quiz submit direct path failed', { msg: String((directErr && directErr.message) || directErr).slice(0, 160) });
        }
      }

      var submit = this._findButtonByText(['提交', '交卷', '完成']);
      if (!submit) {
        var noBtnKey = 'no-submit-button|' + reviewKeyForLog;
        if (!this._quizSubmitLogSeen) this._quizSubmitLogSeen = {};
        if (!this._quizSubmitLogSeen[noBtnKey]) {
          this._quizSubmitLogSeen[noBtnKey] = 1;
          emitRuntimeLog('warn', 'quiz submit attempted but no button found', {
            key: reviewKeyForLog.slice(0, 60),
            hint: '站点既没给 btnBlueSubmit，也没给按文字找得到的提交按钮 —— 这一格是"交不出去"，不是"没尝试"'
          });
        }
        return false;
      }
      emitRuntimeLog('info', 'quiz submit attempted', {
        via: 'submit-button',
        key: reviewKeyForLog.slice(0, 60),
        questions: submitQuestions ? submitQuestions.length : -1
      });
      this._markQuizSubmitPending(effectiveDoc || submitDoc, 'submit-button');
      setTimeout(function () {
        try { submit.click(); } catch (e) {}
      }, 300);

      setTimeout(tryConfirm, 900);
      setTimeout(tryConfirm, 2400);

      return true;
    },


    _isSubmitConfirmDialog: function (node) {
      if (!node || !visible(node)) return false;
      var dialogText = textOf(node);
      var id = String(node.id || '');
      var cls = String(node.className || '');
      if (id === 'confirmSubWin') return true;
      if (id === 'workpop' && node.querySelector('#popok') && node.querySelector('#popcontent')) return true;
      if (cls.indexOf('AlertCon02') !== -1) {
        if (node.querySelector('[onclick*="submitCheckTimes"], .bluebtn, .btnSubmit, .workBtnIndex')) return true;
      }
      if (node.querySelector && node.querySelector('#popok') && node.querySelector('#popcontent')) return true;
      if (node.getAttribute && node.getAttribute('role') === 'alertdialog') {
        if (node.querySelector('[onclick*="submitCheckTimes"], .bluebtn')) return true;
      }
      if (!dialogText) return false;
      return /确认提交|确定提交|确认交卷|是否提交|是否交卷|交卷确认/.test(dialogText);
    },


    _findDialogButtonByText: function (root, targets) {
      if (!root) return null;
      var texts = Array.isArray(targets) ? targets : [targets];
      var buttons = root.querySelectorAll('button, a, input[type="button"], input[type="submit"], .btn, [class*="submit"], [class*="confirm"]');
      for (var i = 0; i < buttons.length; i++) {
        if (!visible(buttons[i])) continue;
        var label = String((buttons[i].textContent || buttons[i].value || '')).trim();
        if (!label) continue;
        for (var j = 0; j < texts.length; j++) {
          if (label.indexOf(texts[j]) !== -1) return buttons[i];
        }
      }
      var wantsSubmit = texts.some(function (text) {
        return /提交|确定|确认|交卷|完成/.test(text);
      });
      if (wantsSubmit) {
        var structural = root.querySelector('#popok, [onclick*="submitCheckTimes"], .bluebtn[role="button"], .bluebtn, .btnSubmit');
        if (structural && visible(structural)) return structural;
      }
      return null;
    },


    _checkSubmitConfirmDialog: function () {
      var selectors = [
        '#workpop',
        '#confirmSubWin',
        '.AlertCon02',
        '.layui-layer',
        '.el-message-box',
        '.ant-modal',
        '.dialog',
        '.modal',
        '[role="dialog"]',
        '[role="alertdialog"]'
      ];

      function searchAll(doc, depth) {
        if (!doc || depth > 3) return null;
        // #232 现场：交卷被拒后页面会先留下「作业提交失败/知道了」的告警层，它们同样是
        // `.AlertCon02` 且带 `.bluebtn`，会抢在验证码窗前被选中 —— 于是确认流程去点「知道了」，
        // 真正的 `#verifyCodeWin` 一次都没被认领。可见的验证码窗必须优先。
        try {
          var vw = doc.getElementById && doc.getElementById('verifyCodeWin');
          if (vw && visible(vw) && vw.querySelector('#inputCode')) return vw;
        } catch (eVw) {}
        for (var i = 0; i < selectors.length; i++) {
          var nodes = doc.querySelectorAll(selectors[i]);
          for (var j = 0; j < nodes.length; j++) {
            if (app._isSubmitConfirmDialog(nodes[j])) return nodes[j];
          }
        }

        var frames = doc.querySelectorAll('iframe');
        for (var k = 0; k < frames.length; k++) {
          try {
            var subDoc = frames[k].contentDocument || (frames[k].contentWindow && frames[k].contentWindow.document);
            var found = searchAll(subDoc, depth + 1);
            if (found) return found;
          } catch (e) {}
        }
        return null;
      }

      try {
        var startDoc = this._getMainDocument() || document;
        return searchAll(startDoc, 0) || searchAll(document, 0);
      } catch (e2) {
        return null;
      }
    },


    // #232b · 站点把「这一发被拒了」说在告知层里，而我们以前只把它静默点掉 ——
    // 日志环里读不到原话，事后只能靠"提交次数在涨、进度不动"反推。两处入口（本函数与
    // `_handleSubmitConfirmDialog` 的告知层分支）必须共用这一份口径（§2 #18），
    // 否则早晚会漂成"只有一处说话"。同一句原话 6 秒内只报一次：这一层会连着来好几拍，
    // 不加这一格就会把日志环冲空（那 200 条里全是同一句「作业提交失败！」）。
    _noteQuizSubmitAlert: function (text) {
      try {
        var clean = String(text || '').replace(/\s+/g, ' ').trim();
        if (!clean) return false;
        var last = this._quizAlertNote || null;
        if (last && last.text === clean && Date.now() - Number(last.at || 0) < 6000) return false;
        this._quizAlertNote = { text: clean, at: Date.now() };
        emitRuntimeLog('warn', 'quiz submit alert', { text: clean.slice(0, 200), layer: 'alert' });
        if (typeof this._setQuizSubmitOutcome === 'function') {
          this._setQuizSubmitOutcome('rejected', null, { text: clean });
        }
        return true;
      } catch (eNote) {
        return false;
      }
    },

    _dismissQuizSubmitAlerts: function (verify) {
      try {
        var doc = verify.win.ownerDocument;
        var layers = doc.querySelectorAll('.AlertCon02');
        for (var i = 0; i < layers.length; i++) {
          var layer = layers[i];
          if (layer === verify.win || !visible(layer)) continue;
          if (String(layer.innerText || '').indexOf('失败') < 0) continue;
          this._noteQuizSubmitAlert(layer.innerText);
          var btns = layer.querySelectorAll('a, button');
          for (var j = 0; j < btns.length; j++) {
            if (String(btns[j].textContent || '').trim() === '知道了') {
              try { btns[j].click(); } catch (eBtn) {}
              break;
            }
          }
        }
      } catch (eAll) {}
    },

    _findWorkVerifyWindow: function (dialog) {
      var win = null;
      try {
        win = dialog && dialog.id === 'verifyCodeWin' ? dialog
          : (dialog && dialog.querySelector ? dialog.querySelector('#verifyCodeWin') : null);
      } catch (e0) { win = null; }
      if (!win) {
        // 传进来的可能是「作业提交失败/知道了」那一层：验证码窗在它后面。只认**可见**的那一枚，
        // 隐藏的旧窗（上一次失败后被站点藏起来）不许打断告警的收尾点击。
        var roots = [];
        try { roots.push(this._resolveQuizSubmitDocument(null)); } catch (eR1) {}
        try { roots.push(this._getMainDocument()); } catch (eR2) {}
        for (var r = 0; r < roots.length && !win; r++) {
          try {
            var cand = roots[r] && roots[r].getElementById ? roots[r].getElementById('verifyCodeWin') : null;
            if (cand && visible(cand) && cand.querySelector('#inputCode')) win = cand;
          } catch (eR3) {}
        }
      }
      if (!win) return null;
      var input = null, img = null;
      try { input = win.querySelector('#inputCode, input[name="inputCode"]'); } catch (e1) { input = null; }
      try { img = win.querySelector('#workVerifyImg, img[src*="verifyCode"]'); } catch (e2) { img = null; }
      if (!input) return null;
      return { win: win, input: input, img: img };
    },

    _solveWorkVerifyCaptcha: function (verify) {
      var self = this;
      var img = verify && verify.img;
      if (!img) {
        emitRuntimeLog('warn', 'quiz submit captcha window has no image', {});
        return;
      }
      var winTries = Number(verify.win && verify.win.__omitoneSolveTries) || 0;
      if (winTries >= 4) return;
      var src = String(img.src || '');
      if (img.__omitoneVerifySrc !== src) {
        img.__omitoneVerifySrc = src;
        img.__omitoneVerifyTries = 0;
      }
      if ((Number(img.__omitoneVerifyTries) || 0) >= 2) return;
      if (this._captchaBusy) return;
      if (verify.win) verify.win.__omitoneSolveTries = winTries + 1;
      img.__omitoneVerifyTries = (Number(img.__omitoneVerifyTries) || 0) + 1;
      this._captchaBusy = true;
      emitRuntimeLog('info', 'quiz submit captcha required, solving', {
        attempt: img.__omitoneVerifyTries
      });
      return this._recognizeCaptchaImage(img).then(function (r) {
        self._captchaBusy = false;
        if (!r || !r.ok) {
          emitRuntimeLog('warn', 'quiz submit captcha unsolved, waiting for manual code', {
            attempt: img.__omitoneVerifyTries,
            reason: String((r && r.error) || '').slice(0, 160)
          });
          return;
        }
        var wrote = false;
        try {
          if (verify.input.isConnected === false) throw new Error('input detached');
          var view = verify.input.ownerDocument && verify.input.ownerDocument.defaultView;
          var Ev = (view && view.Event) || Event;
          verify.input.value = r.code;
          verify.input.dispatchEvent(new Ev('input', { bubbles: true }));
          verify.input.dispatchEvent(new Ev('change', { bubbles: true }));
          wrote = true;
        } catch (eFill) {}
        if (wrote) emitRuntimeLog('info', 'quiz submit captcha filled', { len: String(r.code || '').length });
        else emitRuntimeLog('warn', 'quiz submit captcha fill failed, waiting for manual code', { real: 'unwritable' });
      }).catch(function (e) {
        self._captchaBusy = false;
        emitRuntimeLog('warn', 'quiz submit captcha unsolved, waiting for manual code', {
          attempt: img.__omitoneVerifyTries,
          reason: String(e && e.message || e).slice(0, 160)
        });
      });
    },

    _handleSubmitConfirmDialog: function (dialog) {
      if (!dialog) return false;
      var now = Date.now();
      if (now - this._submitConfirmLastClickAt < 400) return true;

      // #232 现场抓包：交卷前的人机验证窗 `#verifyCodeWin` 就在这一类弹层里（`.AlertCon02`），
      // 空着 `#inputCode` 点「确定」= 拿空 `pyFlag` 去提交，平台必定回「作业提交失败！」
      // 并重新发一张验证码图 —— 于是同一份卷子被无限重交、页面永远停在「待完成」。
      // 空码时先识别填码；识别不了就把窗留着等人工输入，**这一拍绝不点确定**。
      var verify = this._findWorkVerifyWindow(dialog);
      if (verify) {
        this._dismissQuizSubmitAlerts(verify);
        if (!String(verify.input.value || '').trim()) {
          this._solveWorkVerifyCaptcha(verify);
          // 识别不出来时的两条出口：调试档（quizRejectGiveUp=false）把窗留在页面上等人输；
          // 上线版把窗关掉、交回「三次无进展就放手」那条有界路径 —— 两边都不许拿空 pyFlag 去提交。
          var tries = Number(verify.img && verify.img.__omitoneVerifyTries) || 0;
          var debugHold = this.configs && this.configs.quizRejectGiveUp === false;
          if (!debugHold && (!verify.img || (tries >= 2 && !this._captchaBusy))) {
            var hidAt = Number(verify.win.__omitoneHideLogAt) || 0;
            var canSay = Date.now() - hidAt > 5000;
            try {
              var view = verify.win.ownerDocument && verify.win.ownerDocument.defaultView;
              if (view && typeof view.hideWorkVerify === 'function') view.hideWorkVerify();
              else verify.win.style.display = 'none';
            } catch (eHide) {}
            var stillShown = false;
            try { stillShown = visible(verify.win); } catch (eVis) {}
            if (canSay) {
              verify.win.__omitoneHideLogAt = Date.now();
              emitRuntimeLog('warn', stillShown
                ? 'quiz submit captcha window still shown after hide'
                : 'quiz submit captcha unsolved, closing window for bounded retry', { tries: tries });
            }
          }
          return true;
        }
      }

      var submitBtn = this._findDialogButtonByText(dialog, ['提交', '确定', '确认', '交卷', '完成']);
      if (!submitBtn) return false;

      // 「作业提交失败 / 验证码不正确 / 无效的参数」这类**告知层**只是把上一发的失败说给我们听，
      // 点「知道了」是收尾、不是一次提交：记成 confirm-dialog 会让三次停滞额度被白白用光，
      // 真正的那一发还没交出去就先被判了放手（#232 现场：连续四条 confirm-dialog 全是它在响）。
      if (!verify && /作业提交失败|提交失败|无效的参数|验证码不正确/.test(textOf(dialog)) &&
          /知道了/.test(textOf(dialog))) {
        this._submitConfirmLastClickAt = now;
        this._noteQuizSubmitAlert(textOf(dialog));
        try { submitBtn.click(); } catch (eKnow) {}
        return true;
      }

      this._submitConfirmLastClickAt = now;
      console.log('[Omitone] confirm final submit');
      var dialogText = textOf(dialog);
      // ⚠️ **提交账的键只有一处判据**：`_getQuizAccountDocument`（2026-11-10 批次 8）。
      // 这里原先直接传 `null`：`_resolveQuizSubmitDocument(null)` 退回主文档，
      // 于是同一份卷子算出**两个键**（真实日志里那个 `courseId||||knowledgeid` 就是它）——
      // 提交次数记在 A 账、上限读在 B 账，`_shouldSkipQuizBySubmitAttempts` 永远读到 0，
      // 「按卷最多 2 次」形同不存在，表现成用户报过的**疯狂提交**。
      // 现在记账那一路自己会归一，这里显式取**同一份判据**，是为了让本函数下面那两条
      // warn 里的 `currentKey` 就是账本键 —— 别改回手抄第二份表达式（那是分叉的起点）。
      var confDoc = this._getQuizAccountDocument(null);
      if (/未达到及格线|未达到通过标准|请重做|很遗憾/.test(dialogText)) {
        this._rememberCorrectQuizAnswers(null);
        this._rememberWrongQuizAnswers(null);
        this._quizSubmitPending = false;
        this._quizAnswered = false;
        this._quizCurrentAnsweredKeys = {};
        this._quizCurrentAnswerValues = {};
        this._quizCurrentQuestions = null;
        this._quizReadyToSubmit = false;
        this._quizReadyWorkKey = '';
      } else if (/确认提交|确定提交|确认交卷|是否提交|是否交卷|交卷确认/.test(dialogText) || this._hasActiveQuizSubmitForm(null)) {
        var currentKey = this._getQuizWorkKey(confDoc);
        var readyForConfirm = this._quizReadyToSubmit || this._quizSubmitPending || this._quizAnswered;
        if (!readyForConfirm) {
          emitRuntimeLog('warn', 'wait submit confirm until quiz ready', { key: currentKey });
          this._submitConfirmLastClickAt = 0;
          return true;
        }
        if (this._quizReadyWorkKey && currentKey && this._quizReadyWorkKey !== currentKey) {
          // 批次 8 之后这一条**不该再出现**：两侧都按"题目所在文档"算键。
          // 真出现了就是键的算法又分叉了（比如题目文档在弹窗出现后换了），
          // 仍按设计继续提交，但把它留成 warn —— 这正是"上限绕得开"那族故障的探针。
          emitRuntimeLog('warn', 'submit confirm key mismatch, continue because quiz is ready', { readyKey: this._quizReadyWorkKey, key: currentKey });
        }
        this._markQuizSubmitPending(confDoc, 'confirm-dialog');
        // B1：点最终提交之前先向 SW 登记「这一卷要交了」。真卡死时 SW 到点 ping 不到这一页，
        // 才会有界重载；页面不等回执，点提交这一拍不被桥拖住。
        try {
          if (currentKey) {
            var guardNow = Date.now();
            // 确认框可能被每一拍重复处理；guard 每 10 秒最多发一次。
            // SW 侧对同一实例只保留首次登记时间，重发不会把 45 秒预算续命。
            if (this._quizSubmitGuardKey !== currentKey || guardNow - (this._quizSubmitGuardAt || 0) > 10000) {
              this._quizSubmitGuardKey = currentKey;
              this._quizSubmitGuardAt = guardNow;
              var guardLeaf = String(this._lastJumpLeafId || '');
              if (!guardLeaf) {
                var guardActive = document.querySelector('.posCatalog_select.posCatalog_active');
                if (guardActive && guardActive.id) guardLeaf = String(guardActive.id);
              }
              Promise.resolve(bridgeSend('quiz_submit_guard', {
                key: currentKey,
                leaf: guardLeaf,
                doc: this._pageInstanceId || ''
              }, 5000)).catch(function () {});
            }
          }
        } catch (eGuard) {}
      }
      try { submitBtn.click(); } catch (e) {}
      return true;
    },
