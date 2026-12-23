/** Classic MV3 worker. Privileged operations are authorized from browser-owned sender/tab state. */
importScripts('libs/api-url.js', 'libs/prompt.js', 'libs/thinking.js', 'libs/runtime-policy.js', 'libs/captcha.js', 'runtime-log-store.js');
(function () {
  'use strict';
  var policy = self.OmitonePolicy;
  var startedAt = Date.now();
  var configQueue = Promise.resolve();
  var grantQueue = Promise.resolve();
  var RUNTIME_LOGS_KEY = 'runtimeLogs';
  var tabEpochs = Object.create(null);
  var GRANT_MS = 10 * 60 * 1000;
  var IMAGE_LIMIT = 2 * 1024 * 1024;
  var IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon'];
  // B1：提交卡死看门狗。页面在点最终提交前登记；SW 到点 ping 一次，
  // 页面不应答就重载（最多 2 次），仍不应答则把这一卷记进 24 小时放弃账并重载交页。
  var SUBMIT_GUARD_KEY = 'quizSubmitGuards';
  var SUBMIT_HUNG_KEY = 'quizSubmitHung';
  var SUBMIT_GIVEUP_KEY = 'quizSubmitGiveUps';
  var SUBMIT_ALARM = 'omitone:quiz-submit-watch';
  var SUBMIT_GUARD_MS = 45000;
  var SUBMIT_GUARD_PING_MS = 5000;
  var SUBMIT_GUARD_MAX_RELOADS = 2;
  var SUBMIT_HUNG_TTL_MS = 24 * 60 * 60 * 1000;
  var SUBMIT_GIVEUP_TTL_MS = 24 * 60 * 60 * 1000;
  var SUBMIT_GIVEUP_MIRROR_KEY = 'quizSubmitGiveUpMirror';
  var SUBMIT_GIVEUP_MIRROR_LIMIT = 200;
  var SUBMIT_GUARD_DEFER_MAX_MS = 10 * 60 * 1000;
  var submitAlarmWarnAt = 0;
  var submitGuardQueue = Promise.resolve();

  function failure(code, error) { return { success: false, code: code, error: error || code }; }
  function errorText(error) { return error && error.message ? String(error.message) : String(error || 'request failed'); }
  function chromeCall(target, method, args) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () { finish(new Error('browser operation timeout')); }, 5000);
      function finish(error, result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(result);
      }
      try {
        target[method].apply(target, args.concat(function (result) {
          var error = chrome.runtime.lastError;
          finish(error ? new Error(error.message || 'browser operation failed') : null, result);
        }));
      } catch (error) { finish(error); }
    });
  }
  function storageGet(area, key) { return chromeCall(chrome.storage[area], 'get', [key]); }
  function storageSet(area, value) { return chromeCall(chrome.storage[area], 'set', [value]); }

  // 单实例日志服务。浏览器身份与带超时的存储能力留在宿主，不传整个 chrome 对象。
  var runtimeLogs = self.OmitoneRuntimeLogStore.create({
    read: function () {
      return storageGet('local', RUNTIME_LOGS_KEY).then(function (stored) { return stored && stored[RUNTIME_LOGS_KEY]; });
    },
    write: function (logs) {
      var patch = {}; patch[RUNTIME_LOGS_KEY] = logs;
      return storageSet('local', patch);
    },
    authorize: function (sender, clear) {
      var popup = isPopup(sender);
      if (clear && !popup) return false;
      return (popup ? Promise.resolve({ scope: 'popup' }) : pageScope(sender)).then(function (scope) {
        return ['popup', 'study', 'captcha'].indexOf(scope.scope) !== -1;
      });
    },
    now: Date.now
  });
  function serialGrant(work) {
    var task = grantQueue.then(work);
    grantQueue = task.catch(function () {});
    return task;
  }
  function withSubmitGuards(work) {
    var task = submitGuardQueue.then(work);
    submitGuardQueue = task.catch(function () {});
    return task;
  }
  function readSubmitGuards() {
    return storageGet('session', SUBMIT_GUARD_KEY).then(function (stored) {
      var map = stored && stored[SUBMIT_GUARD_KEY];
      var out = {};
      if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
      Object.keys(map).forEach(function (id) {
        var rec = map[id];
        if (/^\d+$/.test(id) && rec && typeof rec === 'object' && typeof rec.key === 'string' && rec.key) out[id] = rec;
      });
      return out;
    });
  }
  function writeSubmitGuards(map) {
    var patch = {};
    patch[SUBMIT_GUARD_KEY] = map;
    return storageSet('session', patch);
  }
  function readSubmitHung() {
    return storageGet('session', SUBMIT_HUNG_KEY).then(function (stored) {
      var map = stored && stored[SUBMIT_HUNG_KEY];
      var out = {};
      var now = Date.now();
      if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
      Object.keys(map).forEach(function (key) {
        var rec = map[key];
        if (rec && typeof rec === 'object' && now - (Number(rec.at) || 0) < SUBMIT_HUNG_TTL_MS) out[key] = rec;
      });
      return out;
    });
  }
  function writeSubmitHung(map) {
    var patch = {};
    patch[SUBMIT_HUNG_KEY] = map;
    return storageSet('session', patch);
  }
  function addSubmitHung(rec) {
    return readSubmitHung().then(function (map) {
      map[rec.key] = { key: rec.key, leaf: rec.leaf || '', at: Date.now() };
      return writeSubmitHung(map);
    });
  }
  function giveUpKey(tabId, key) { return String(tabId) + '|' + String(key || ''); }
  function readSubmitGiveUps() {
    return storageGet('session', SUBMIT_GIVEUP_KEY).then(function (stored) {
      var map = stored && stored[SUBMIT_GIVEUP_KEY];
      var out = {};
      var now = Date.now();
      if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
      Object.keys(map).forEach(function (id) {
        var rec = map[id];
        if (rec && typeof rec === 'object' && now - (Number(rec.at) || 0) < SUBMIT_GIVEUP_TTL_MS) out[id] = rec;
      });
      return out;
    });
  }
  function writeSubmitGiveUps(map) {
    var patch = {};
    patch[SUBMIT_GIVEUP_KEY] = map;
    return storageSet('session', patch);
  }
  function addSubmitGiveUp(tabId, rec) {
    return readSubmitGiveUps().then(function (map) {
      map[giveUpKey(tabId, rec.key)] = {
        tab: tabId, key: rec.key, leaf: rec.leaf || '', at: Date.now()
      };
      return writeSubmitGiveUps(map);
    }).then(function () {
      return addSubmitGiveUpMirror(rec).catch(function () {});
    });
  }
  // 浏览器重启会清空 storage.session；放弃账另存一份按**卷的 key**索引的本地摘要，
  // 这样同一卷在重启后仍不会重新武装看门狗。tabId 不进本地键（重启后 tab id 会变）。
  function readSubmitGiveUpMirror() {
    return storageGet('local', SUBMIT_GIVEUP_MIRROR_KEY).then(function (stored) {
      var map = stored && stored[SUBMIT_GIVEUP_MIRROR_KEY];
      var out = {};
      var now = Date.now();
      if (!map || typeof map !== 'object' || Array.isArray(map)) return out;
      Object.keys(map).forEach(function (key) {
        var rec = map[key];
        if (rec && typeof rec === 'object' && typeof rec.key === 'string' && rec.key &&
            now - (Number(rec.at) || 0) < SUBMIT_GIVEUP_TTL_MS) out[key] = rec;
      });
      return out;
    });
  }
  function writeSubmitGiveUpMirror(map) {
    var patch = {};
    patch[SUBMIT_GIVEUP_MIRROR_KEY] = map;
    return storageSet('local', patch);
  }
  function addSubmitGiveUpMirror(rec) {
    if (!rec || typeof rec.key !== 'string' || !rec.key) return Promise.resolve();
    return readSubmitGiveUpMirror().then(function (map) {
      map[rec.key] = { key: rec.key, leaf: rec.leaf || '', at: Date.now() };
      var keys = Object.keys(map);
      if (keys.length > SUBMIT_GIVEUP_MIRROR_LIMIT) {
        keys.sort(function (a, b) { return (Number(map[a].at) || 0) - (Number(map[b].at) || 0); });
        while (keys.length > SUBMIT_GIVEUP_MIRROR_LIMIT) delete map[keys.shift()];
      }
      return writeSubmitGiveUpMirror(map);
    });
  }
  function removeSubmitGiveUpMirror(key) {
    var k = String(key || '');
    if (!k) return Promise.resolve(false);
    return readSubmitGiveUpMirror().then(function (map) {
      if (!map[k]) return false;
      delete map[k];
      return writeSubmitGiveUpMirror(map).then(function () { return true; });
    });
  }
  function isSubmitGaveUp(tabId, key) {
    return readSubmitGiveUps().then(function (map) {
      if (map[giveUpKey(tabId, key)]) return true;
      return readSubmitGiveUpMirror().then(function (mirror) {
        return !!mirror[String(key)];
      });
    });
  }
  function removeSubmitGiveUp(tabId, key) {
    var removed = false;
    return readSubmitGiveUps().then(function (map) {
      var id = giveUpKey(tabId, key);
      if (!map[id]) return;
      removed = true;
      delete map[id];
      return writeSubmitGiveUps(map);
    }).then(function () {
      return removeSubmitGiveUpMirror(key);
    }).then(function (removedMirror) { return removed || removedMirror; });
  }
  function submitWatchdogLog(level, message, meta) {
    try {
      var sender = { id: chrome.runtime.id, url: chrome.runtime.getURL('popup/popup.html'), frameId: 0 };
      return runtimeLogs.handle({ type: 'runtime_log_append', payload: { level: level, message: message, meta: meta || null } }, sender)
        .catch(function () {});
    } catch (e) { return Promise.resolve(); }
  }
  function ensureSubmitAlarm(map) {
    map = map || {};
    var ids = Object.keys(map);
    if (!ids.length) {
      try { chrome.alarms.clear(SUBMIT_ALARM); } catch (e) {}
      return;
    }
    var now = Date.now();
    var earliest = now;
    ids.forEach(function (id) {
      var at = Number(map[id] && map[id].at) || 0;
      if (at && at < earliest) earliest = at;
    });
    try { chrome.alarms.create(SUBMIT_ALARM, { when: Math.max(now + 1000, earliest + SUBMIT_GUARD_MS) }); } catch (e) {
      if (Date.now() - submitAlarmWarnAt > 300000) {
        submitAlarmWarnAt = Date.now();
        submitWatchdogLog('warn', 'quiz submit watchdog alarm create failed', { error: String(e && e.message || e) });
      }
    }
  }
  function armSubmitAlarmFallback() {
    // 单发 alarm 一旦在 storage 读超时里被消费掉，后面再也不会醒；读不出也要先把下一次排上。
    try {
      chrome.alarms.create(SUBMIT_ALARM, { when: Date.now() + 30000 });
    } catch (e) {
      if (Date.now() - submitAlarmWarnAt > 300000) {
        submitAlarmWarnAt = Date.now();
        submitWatchdogLog('warn', 'quiz submit watchdog fallback alarm failed', { error: String(e && e.message || e) });
      }
    }
  }
  function noteSubmitGuard(tabId, payload) {
    return withSubmitGuards(function () {
      return readSubmitGiveUps().then(function (giveups) {
        if (giveups[giveUpKey(tabId, payload.key)]) {
          // 这一卷已经因为提交卡死被放弃：页面若重载后又点了提交，不再重新武装看门狗。
          return { success: true, ignored: true };
        }
        return readSubmitGiveUpMirror().then(function (mirror) {
          if (mirror[String(payload.key)]) return { success: true, ignored: true };
          return readSubmitGuards().then(function (map) {
          var id = String(tabId);
          var prev = map[id];
          var sameKey = !!(prev && prev.key === payload.key);
          // 同一份页面反复点确认（或每一拍重发 guard）不能把 45 秒预算无限续期：
          // 只有换了页面实例（重载后）或换了卷子才重置计数起点。
          var sameDoc = sameKey && (!payload.doc || !prev.doc || prev.doc === payload.doc);
          var at = sameDoc && prev.at ? (Number(prev.at) || Date.now()) : Date.now();
          var reloads = sameKey ? (Number(prev.reloads) || 0) : 0;
          var deferReloads = sameKey ? (Number(prev.deferReloads) || 0) : 0;
          map[id] = { key: payload.key, leaf: payload.leaf || '', doc: payload.doc || '', at: at, reloads: reloads, deferReloads: deferReloads };
          return writeSubmitGuards(map).then(function () {
            ensureSubmitAlarm(map);
            return { success: true };
          });
        });
      });
    });
  });
  }
  function pingSubmitTab(tabId) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { finish({ ok: false, why: 'timeout' }); }, SUBMIT_GUARD_PING_MS);
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result || { ok: false, why: 'timeout' });
      }
      try {
        chrome.tabs.sendMessage(tabId, { type: 'quiz_submit_ping' }, function (response) {
          if (chrome.runtime.lastError) { finish({ ok: false, why: 'no-content' }); return; }
          if (!response || typeof response !== 'object') { finish({ ok: false, why: 'no-content' }); return; }
          finish({ ok: !!response.ok, why: String(response.why || ''), doc: String(response.doc || '') });
        });
      } catch (e) { finish({ ok: false, why: 'no-content' }); }
    });
  }
  function reloadSubmitTab(tabId) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () { finish(); }, 5000);
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      }
      try {
        chrome.tabs.reload(tabId, {}, function () { void chrome.runtime.lastError; finish(); });
      } catch (e) { finish(); }
    });
  }
  function tickSubmitGuards() {
  return withSubmitGuards(function () {
    return readSubmitGuards().then(function (map) {
      var now = Date.now();
      var ids = Object.keys(map);
      return Promise.all(ids.map(function (id) {
        var rec = map[id];
        var tabId = Number(id);
        if (!rec || !Number.isInteger(tabId)) { delete map[id]; return Promise.resolve(); }
        if (now - (Number(rec.at) || 0) < SUBMIT_GUARD_MS) return Promise.resolve();
        return chromeCall(chrome.tabs, 'get', [tabId]).then(function (tab) {
          if (!tab || !policy.httpUrl(tab.url) || !policy.isChaoxingUrl(tab.url)) { delete map[id]; return; }
          if (tab.discarded || (tab.status && tab.status !== 'complete')) {
            var deferNow = Date.now();
            if (!rec.deferredAt) rec.deferredAt = deferNow;
            rec.at = deferNow;
            if (deferNow - rec.deferredAt > SUBMIT_GUARD_DEFER_MAX_MS) {
              if (tab.discarded) {
                delete map[id];
                return submitWatchdogLog('warn', 'quiz submit guard dropped, tab discarded too long', {
                  tab: tabId, key: rec.key, status: String(tab.status || ''), discarded: true,
                  hint: '标签休眠不是卷子卡死的证据；唤醒后重新点提交会重新登记，不记 24h 放弃账'
                });
              }
              var deferReloads = Number(rec.deferReloads) || 0;
              if (deferReloads < 1) {
                rec.deferReloads = deferReloads + 1;
                rec.deferredAt = 0;
                rec.at = Date.now();
                return reloadSubmitTab(tabId).then(function () {
                  return submitWatchdogLog('error', 'quiz submit guard deferred too long, reload once', {
                    tab: tabId, key: rec.key, status: String(tab.status || ''),
                    attempt: rec.deferReloads, hint: '页面连续 10 分钟未完成加载；先重载交页，不记 24h 放弃账'
                  });
                });
              }
              delete map[id];
              return submitWatchdogLog('error', 'quiz submit guard dropped, tab not ready too long', {
                tab: tabId, key: rec.key, status: String(tab.status || ''), discarded: false,
                hint: '重载一次仍未完成加载；停止看门狗，不记 24h 放弃账（这不是卷子卡死的证据）'
              });
            }
            if (!rec.deferLoggedAt || deferNow - rec.deferLoggedAt > 10 * 60 * 1000) {
              rec.deferLoggedAt = deferNow;
              submitWatchdogLog('info', 'quiz submit guard deferred, tab not ready', {
                tab: tabId, key: rec.key, status: String(tab.status || ''), discarded: !!tab.discarded
              });
            }
            return;
          }
          rec.deferredAt = 0;
          rec.deferLoggedAt = 0;
          rec.deferReloads = 0;
          return isSubmitGaveUp(tabId, rec.key).then(function (gaveUp) {
            if (gaveUp) {
              delete map[id];
              return submitWatchdogLog('info', 'quiz submit guard ignored, quiz already gave up', {
                tab: tabId, key: rec.key, leaf: rec.leaf
              });
            }
            return pingSubmitTab(tabId).then(function (ping) {
              if (ping.ok) {
                if (rec.doc && ping.doc && rec.doc !== ping.doc) {
                  delete map[id];
                  return submitWatchdogLog('info', 'quiz submit guard dropped, page instance changed', {
                    tab: tabId, key: rec.key, guardDoc: rec.doc, liveDoc: ping.doc
                  });
                }
                delete map[id];
                return;
              }
              if (ping.why === 'no-content' || ping.why === 'no-page') {
                delete map[id];
                return submitWatchdogLog('warn', 'quiz submit guard dropped, page runtime not injected', {
                  tab: tabId, key: rec.key, why: ping.why
                });
              }
              var reloads = Number(rec.reloads) || 0;
              if (reloads < SUBMIT_GUARD_MAX_RELOADS) {
                rec.reloads = reloads + 1;
                rec.at = Date.now();
                return reloadSubmitTab(tabId).then(function () {
                  return submitWatchdogLog('warn', 'quiz submit hung, reload page', {
                    tab: tabId, attempt: rec.reloads, key: rec.key, leaf: rec.leaf
                  });
                });
              }
              return addSubmitGiveUp(tabId, rec).catch(function () {})
                .then(function () { return addSubmitHung(rec); }).catch(function () {})
                .then(function () {
                  delete map[id];
                  return submitWatchdogLog('warn', 'quiz submit hung, give up quiz', {
                    tab: tabId, key: rec.key, leaf: rec.leaf, reloads: reloads
                  });
                }).then(function () { return reloadSubmitTab(tabId); })
                .then(function () {
                  return submitWatchdogLog('warn', 'quiz submit hung, reload to hand off', { tab: tabId, key: rec.key });
                });
            });
          });
        }).catch(function () { delete map[id]; });
      })).then(function () {
        return writeSubmitGuards(map);
      }).then(function () {
        ensureSubmitAlarm(map);
      });
    });
  }).catch(function (err) {
    // 存储读超时只吞掉这一拍；先把下一次 alarm 排上，别让单发闹钟永久消失。
    armSubmitAlarmFallback();
    return submitWatchdogLog('warn', 'quiz submit watchdog tick unreadable, rearmed', { error: String(err && err.message || err) });
  });
}
function grantKey(tabId) { return 'omitoneCaptchaGrant:' + tabId; }
  function removeGrant(tabId) { return chromeCall(chrome.storage.session, 'remove', [grantKey(tabId)]); }
  function revokeTab(tabId) {
    tabEpochs[tabId] = (tabEpochs[tabId] || 0) + 1;
    serialGrant(function () { return removeGrant(tabId); }).catch(function () {});
  }
  chrome.tabs.onRemoved.addListener(function (tabId) {
    revokeTab(tabId);
    // 批次 93：标签页没了，它那一枚的「上次在哪刷课」也就没意义了
    // 批次 134：这一发也要落盘 —— 只删内存的话，SW 一醒又从 session 把死标签页那格捞回来，
    //   而标签页 id 在浏览器重启后**可能复用**，那就会被读成「这一枚刚才在刷课」。
    //   ⚠️ 先判有再删：`delete` 对不存在的键照样返回 true，写成 `if (delete ...)` 等于
    //      每关一枚无关标签页就补一次整本账。
    if (tabStudyMemory[tabId]) { delete tabStudyMemory[tabId]; persistTabStudyMemory(); }
  });

  // ── 从学习通页面打开的验证码窗口：自动授一个限时、绑定网址的权限 ──────
  // 只认「opener 是学习通」+「目标网址像验证码页」两条同时成立。
  // 单看网址会被任意网站利用（旧实现就是凭网址猜的），所以 opener 这条不能省。
  var CAPTCHA_URL_RE = /(verif|captcha|checkcode|validate|seccode|yzm|\/code|captchaImage)/i;
  function looksLikeCaptchaUrl(url) {
    if (!policy.httpUrl(url) || policy.isChaoxingUrl(url)) return false;
    return CAPTCHA_URL_RE.test(url);
  }
  function autoGrantTab(tab) {
    if (!tab || !Number.isInteger(tab.id) || !Number.isInteger(tab.openerTabId)) return Promise.resolve();
    var url = tab.url || tab.pendingUrl;
    if (!looksLikeCaptchaUrl(url)) return Promise.resolve();
    var tabId = tab.id;
    return chromeCall(chrome.tabs, 'get', [tab.openerTabId]).then(function (opener) {
      if (!opener || !policy.isChaoxingUrl(opener.url)) return;
      return serialGrant(function () {
        return chromeCall(chrome.storage.session, 'get', [grantKey(tabId)]).then(function (existing) {
          var had = existing && existing[grantKey(tabId)];
          if (had && had.url === url && had.expiresAt > Date.now()) return;   // 已经授过就不重写
          var stored = {};
          stored[grantKey(tabId)] = { url: url, expiresAt: Date.now() + GRANT_MS };
          return storageSet('session', stored);
        });
      });
    }).catch(function () {});
  }
  chrome.tabs.onCreated.addListener(function (tab) { autoGrantTab(tab); });
  chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
    if (typeof changeInfo.url !== 'string') return;
    revokeTab(tabId);
    queueTabStudyNote(tabId, changeInfo.url);   // 批次 134：先补齐账再记（见 queueTabStudyNote 上那段）
    autoGrantTab(tab);
  });

  // ── 每一枚标签页「上一次是在哪一页刷课」的台账（批次 93）───────────────────
  // ⚠️ 为什么这件事只能记在 SW：要判的是「**这一枚**标签页刚才还在刷课，现在被站点顶走了」，
  //    而刷课页在 `mooc1.chaoxing.com`、被顶回去落在 `i.mooc.chaoxing.com` ——
  //    同一枚标签页里不同源的 sessionStorage 是**两块地方**（批次 82-B 的口径），
  //    页面自己写的账换源就读不回来；localStorage 又是跨标签页共享的，分不出"哪一枚"。
  //    只有 SW 的 tabId 视角能把同一枚标签页的两段对上，而且它本来就听着 tabs 事件。
  // ⚠️ 数"有几枚学习页"不需要 "tabs" 权限：`host_permissions` 里有 `*://*.chaoxing.com/*`，
  //    按 2026-11-17 现场实测 `chrome.tabs.query({})` 2/2 枚都读得到 url。
  //    这一格是 AGENTS §2 #15（同一账号一次只许有一枚学习页）唯一能机器核对的地方。
  var STUDY_URL_RE = /\/mycourse\/studentstudy\b/i;
  // ── 队列 #78：「同一门课不许一边刷课一边考」的网址判据 ──────────────────────
  // ⚠️ 这一族网址必须与页面侧 `src/page/70-quiz-flow.js` 里 `_detectQuiz` 那句「真的在测验页面」
  //    的佐证**同一套**（集成层拿逐支互相对上钉住它）。两份各写一份必然漂移 —— 漂移之后
  //    「这一门正在被考」读回来的是假的"没在考"，而那正是用户那条规矩被踩掉的时候（AGENTS §2 #18 同族）。
  var EXAM_URL_RE = /ananas\/modules\/work|api\/work|work\/do(Home)?Work|exam\/test|testpaper|reVersionTestStartNew|selectWorkQuestion/i;
  var COURSE_ID_MAX = 40;   // 课号/班号封顶：脏值不许把地址尾巴塞进判定与日志
  var STUDY_AWAY_WINDOW_MS = 30 * 60 * 1000;   // 被顶走多久之内还算「这一枚本来是学习页」
  var STUDY_RESCUE_CAP = 2;                     // 一枚标签页最多自己回去几次（防「回去→又被顶→再回去」打转）
  var STUDY_MEMORY_MAX = 32;                    // 台账封个底，别让开过很多标签页的会话无限涨
  // 队列 #295：页面自报「这一趟是我自己要送回去的」到真回到学习页的最长间隔。
  // 自报就写在导航前一拍，正常是**毫秒级**；这一格只用来挡「自报了却迟迟没走」（那一发不能算这一趟的凭据）。
  var STUDY_SELF_RETURN_MS = 60 * 1000;
  var tabStudyMemory = Object.create(null);

  // ── 批次 134：这本账要扛得住 SW 休眠（会话任务 #176 的根因）───────────────────
  // MV3 的 service worker 闲几十秒就被回收，而「被顶走」这一族恰恰发生在**页面自己不再动**
  // 的那段 —— 现场那份 200 条日志里，被推到用户中心的那一枚停了 105 分钟
  // （`emptyForMs` 6,166,238 → 6,310,000），SW 早就睡过去好几轮。
  // 只写在内存时它一醒 `tabStudyMemory` 是空的，页面问到的就是 `never-study`，
  // 于是落成「这一页压根不是插件带来的」那一格（每份页面只说一次）——
  // **那一枚再也不会被送回去，也不出一条异常**，用户看到的就成了「被推到用户中心后只能反复手动刷新」。
  // `chrome.storage.session` 是这一族唯一合适的落点：只在内存里、浏览器重启即清
  // （那时「刚才在刷课」的 30 分钟窗本来就过期了），而且**不需要新权限**。
  var STUDY_MEMORY_KEY = 'omitoneStudyTabs';
  var studyMemoryLoaded = false;                    // 每个 SW 生命周期只向存储补一次
  var studyMemoryQueue = Promise.resolve();         // 串行写，避免两份快照互相盖

  function pruneStudyMemory(map, max) {
    var ids = Object.keys(map);
    if (ids.length <= max) return map;
    ids.sort(function (a, b) { return (Number(map[a].studyAt) || 0) - (Number(map[b].studyAt) || 0); });
    for (var i = 0; i < ids.length - max; i += 1) delete map[ids[i]];
    return map;
  }

  /**
   * 存储里那份 + 内存里那份收敛成一本账（纯函数，`tools/integration-test.js` 取出去真跑）。
   * ⚠️ 「谁新听谁」而不是「谁后到听谁」：SW 醒来时内存里可能已经有**这一轮**刚写的导航，
   *    而存储里是睡过去之前那一轮的旧账 —— 拿旧账覆盖新账会把 `rescues` 打回 0，
   *    「回去→被顶→再回去」的上限就此失效（AGENTS §2 #13 同一族）。
   * 形状不对的条目一律丢掉：脏值喂进 `studyRescueVerdict` 会拼出一条假的导航地址。
   */
  function mergeStudyMemory(stored, live, max) {
    var out = Object.create(null);
    var maps = [stored, live];
    for (var m = 0; m < maps.length; m += 1) {
      var src = maps[m];
      if (!src || typeof src !== 'object') continue;
      var ids = Object.keys(src);
      for (var i = 0; i < ids.length; i += 1) {
        var id = ids[i];
        var rec = src[id];
        if (!rec || typeof rec !== 'object') continue;
        var href = typeof rec.studyHref === 'string' ? rec.studyHref : '';
        var at = Number(rec.studyAt);
        if (!href || !Number.isFinite(at) || at <= 0) continue;
        var away = Number(rec.awayAt);
        var rescues = Number(rec.rescues);
        var backAt = Number(rec.selfReturnAt);
        var next = {
          studyHref: href, studyAt: at,
          awayAt: Number.isFinite(away) && away > 0 ? away : 0,
          rescues: Number.isFinite(rescues) && rescues > 0 ? Math.floor(rescues) : 0,
          // 队列 #295：自报那一格也要过这道闸 —— 形状不对一律归零，脏值不许冒充「插件送的」
          selfReturnAt: Number.isFinite(backAt) && backAt > 0 ? Math.floor(backAt) : 0,
          selfReturnHref: typeof rec.selfReturnHref === 'string' ? rec.selfReturnHref.slice(0, 300) : ''
        };
        var had = out[id];
        // ⚠️ 整本按「谁新听谁」，但**自报那一格单独比**：两本账的 `studyAt` 常常完全相同
        //    （同一枚标签页睡过去前后没再导航），这时内存那一本会把存储里刚写的自报整格抹掉 ——
        //    症状正是「明明自报过、回来却读成没自报」，与不持久化同一个形状（AGENTS §2 #25 那一族）。
        if (had && next.selfReturnAt < had.selfReturnAt) {
          next.selfReturnAt = had.selfReturnAt;
          next.selfReturnHref = had.selfReturnHref;
        }
        if (had && had.selfReturnAt < next.selfReturnAt && next.studyAt < had.studyAt) {
          had.selfReturnAt = next.selfReturnAt;
          had.selfReturnHref = next.selfReturnHref;
        }
        if (!had || next.studyAt >= had.studyAt) out[id] = next;
      }
    }
    return pruneStudyMemory(out, Number(max) > 0 ? Number(max) : STUDY_MEMORY_MAX);
  }

  /** 把一件事排到这本账的串行队列后面：读要合并、写要整本快照，两边并发会互相盖 */
  function studyMemoryThen(work) {
    var task = studyMemoryQueue.then(work);
    studyMemoryQueue = task.catch(function () {});   // 队列本身不许被一次失败毒死（§5：护栏不能写成永久失效）
    return task;
  }

  /** 排队补账（不排队）：只有排在 `studyMemoryThen` 里才许调它 */
  function hydrateStudyMemoryNow() {
    if (studyMemoryLoaded) return Promise.resolve(true);
    // `storageGet` 走 `chromeCall`，自带 5 秒超时（AGENTS §2 #2：新增 await 必须可超时）
    return storageGet('session', STUDY_MEMORY_KEY).then(function (stored) {
      tabStudyMemory = mergeStudyMemory(stored && stored[STUDY_MEMORY_KEY], tabStudyMemory, STUDY_MEMORY_MAX);
      studyMemoryLoaded = true;
      return true;
    });
  }

  /** 向 session 补一次账（每个 SW 生命周期只成功跑一次）；问不到就交回 false，由调用方说「读不出」 */
  function hydrateStudyMemory() {
    return studyMemoryThen(hydrateStudyMemoryNow).catch(function () { return false; });
  }

  function persistStudyMemoryNow() {
    var patch = {};
    // 排队期间内存还会变，落盘的是一份复制的快照，不是活对象
    patch[STUDY_MEMORY_KEY] = JSON.parse(JSON.stringify(tabStudyMemory));
    return storageSet('session', patch);
  }

  /**
   * 写穿到 session：整本快照一次落，失败只当没写成功（下次读还是内存那一本），不许拖住事件回调。
   * ⚠️ **落笔前必须先补账，补不上就这一发干脆不写** —— SW 刚醒时内存里只有「这一轮」见过的那一两枚，
   *    直接写等于把睡过去之前那一本（含 `rescues` 计数）整本抹掉：症状与不持久化一样，还更难查。
   */
  function persistTabStudyMemory() {
    studyMemoryThen(function () {
      return studyMemoryLoaded ? true : hydrateStudyMemoryNow().catch(function () { return false; });
    }).then(function (ready) {
      if (ready !== true) return undefined;
      return studyMemoryThen(persistStudyMemoryNow);
    }).catch(function () {});
  }

  /**
   * 事件回调走这一条：先把账补齐，再记这一笔（批次 134）。
   * ⚠️ 顺序不能反 —— SW 刚醒时内存是空的，直接 `noteTabStudyUrl` 会：
   *    ①「被顶走」那一发因为读不到 `old` 而**不落 awayAt**（于是"刚被顶走"说不成，回来也不算自愈）；
   *    ② 更贵的一族：学习页那一发把 `rescues` 当 0 重写，合并时「谁新听谁」又让它盖掉存储里那格 ——
   *      「回去→被顶→再回去」的上限照样数不满（那就是 #176 死循环的另一半）。
   */
  function queueTabStudyNote(tabId, url) {
    hydrateStudyMemory().then(function () {
      noteTabStudyUrl(tabId, url);   // 记账自己会落盘（账已补齐，落的才是整本）
    }).catch(function () {
      noteTabStudyUrl(tabId, url);   // 存储问不到也要记进内存，那一发落盘会自己跳过（不许写坏旧账）
    });
  }

  /**
   * 取这一枚标签页的账；内存没有就去 session 补一次（SW 刚醒那一族）。
   * @returns {Promise<{memory:(Object|null), known:boolean}>}
   *   ⚠️ `known:false` = **存储问不到**，调用方不许把它读成「这一枚从来没刷课」
   *      （AGENTS §2 #12：读不出单独占一格，压成两态迟早变成"我有一科一直没刷"）
   */
  function readTabStudyMemory(tabId) {
    if (tabStudyMemory[tabId]) return Promise.resolve({ memory: tabStudyMemory[tabId], known: true });
    if (studyMemoryLoaded) return Promise.resolve({ memory: null, known: true });
    return hydrateStudyMemory().then(function (ok) {
      return { memory: tabStudyMemory[tabId] || null, known: ok === true };
    });
  }

  function pruneTabStudyMemory() {
    tabStudyMemory = pruneStudyMemory(tabStudyMemory, STUDY_MEMORY_MAX);
  }

  /**
   * 「这一趟是谁把这一枚送回学习页的」那一格（队列 #295，批次 473 裁下的边界）。
   * 纯函数，`tools/integration-test.js` 与 `tools/background-test.js` 都把它从本文件里取出来真跑。
   *
   * 后台原本只从 `tabs.onUpdated` 的 `changeInfo.url` 喂进来 —— 拿得到地址、拿不到起因，
   * 所以站点自己弹回、用户自己点返回、插件自己送回在这一格里是同一个形状。
   * 现在页面在导航**前一拍**发一枚自报（`study_return_mark`）、后台拿到回执才走人，
   * 于是「插件送的」那一形第一次有了读得回来的凭据。
   *
   * ⚠️ 五格各占一格，不许压成两态（AGENTS §2 #12）：
   *   `self-declared`   账上有自报、在窗口内、课号+班号与回来这一枚成对相同 → **证得到**是插件自己送的
   *   `none-on-record`  账上压根没有自报 → 只说明「没收到过自报」，⛔ 读成「是站点/用户送的」
   *                     （自报那一发走的是页面→content 那一跳，真导航能把它掐掉，批次 473 现场实测过）
   *   `stale`           自报过，但距今超过 `STUDY_SELF_RETURN_MS` → 那一发对应的不是这一趟
   *   `other-course`    自报过、在窗口内，但课号+班号对不上 → 中间还夹了一趟别的导航
   *   `unreadable`      自报过、在窗口内，可课号/班号读不成对 → 数不出来，保守说话（⛔ 塌进上面任何一格）
   *
   * ⛔ 这一格**不参与** `rescues` 与上限：批次 473 已裁「读不回来的凭据一旦接进预算，上限就变成空尺」，
   *    而这一格最弱的那一态（`none-on-record`）至今仍读不回「不是我们送的」。它只负责把话说明白。
   */
  function studyDeliveredBy(memory, url, now) {
    var m = memory || {};
    var at = Number(m.selfReturnAt) || 0;
    if (!at) return 'none-on-record';
    if (!Number.isFinite(Number(now)) || Number(now) - at > STUDY_SELF_RETURN_MS) return 'stale';
    var gone = urlCourseKey(m.selfReturnHref);
    var back = urlCourseKey(url);
    if (!gone.ok || !back.ok) return 'unreadable';
    return (gone.courseId === back.courseId && gone.clazzId === back.clazzId) ? 'self-declared' : 'other-course';
  }

  /**
   * 队列 #295：把页面那一发「这一枚我要自己送回学习页」的自报落进这本账 —— **只记账，绝不导航**。
   * 纯函数化的意义：`tools/integration-test.js` 能把这条链连同持久化一起从盘上取出去真跑
   * （只测路由那一格的回执，证不了「账真的落进了 `chrome.storage.session`」那一半，§2 #25 同族）。
   *
   * ⚠️ 顺序照批次 134：**先补账再落笔**。补不到账就明说 `unreadable`，⛔ 回 `success` 冒充「记上了」——
   *    那样页面会以为证人到位了，回来那一格却只能落 `none-on-record`，两边说的不是同一件事（§2 #18）。
   * 五格各占一格（§2 #12）：`marked`／`no-ledger`（这本账压根不认得这一枚）／`not-away`（没被顶走过，
   * 这一枚自报对不上任何一趟）／`unreadable`（存储问不到）／`invalid`（形状不对，直接拒）。
   */
  function markTabStudyReturn(tabId, href) {
    if (!Number.isInteger(tabId) || typeof href !== 'string' || !href) return Promise.resolve('invalid');
    return hydrateStudyMemory().then(function (known) {
      if (known !== true) return 'unreadable';
      var rec = tabStudyMemory[tabId];
      if (!rec || !rec.studyHref) return 'no-ledger';
      if (!(Number(rec.awayAt) > 0)) return 'not-away';
      rec.selfReturnAt = Date.now();
      rec.selfReturnHref = String(href).slice(0, 300);
      persistTabStudyMemory();
      return 'marked';
    });
  }

  /**
   * 只从 `tabs.onUpdated` 的 `changeInfo.url` 喂进来。
   * ✅ 批次 134 更正了原注释里那句「SW 睡着时漏掉的导航不会补记」：账现在写在
   *    `chrome.storage.session`，睡着**丢的只是导航事件**，不是整本账 ——
   *    真漏掉的那一发（睡过去期间发生的导航）仍属「读不出」，调用方拿不到账时保守。
   */
  function noteTabStudyUrl(tabId, url) {
    if (!Number.isInteger(tabId) || typeof url !== 'string') return;
    var now = Date.now();
    var old = tabStudyMemory[tabId];
    var before = old ? (Number(old.rescues) || 0) : 0;
    if (STUDY_URL_RE.test(url)) {
      // 「这一枚之前在别处（awayAt 已记）」且上一次刷课还在时间窗内 —— 走回来就算自愈一次，
      // 上限的存在是为了挡「回去→被顶→再回去」打转（AGENTS §2 #13：这类账只能在真前进时清零）。
      // ⚠️ 但「走回来」还得**成对认出同一门课**（批次 466，队列 #277）：插件自己那一族换课导航
      //   （刷完这门去用户中心领下一门 / 去下一门的课程主页）同样是一次「离开学习页再回来」，
      //   旧判据只看时刻窗，于是每换一门白记一次自愈 —— 两三扇门之后 `rescue-cap` 把**真被顶下线**
      //   那一格一起挡掉，用户看到的就是「被推到用户中心之后再也不回去」。课号+班号成对**不同**
      //   = 这一枚换了主人，账跟着换新主人（rescues 归零，⛔ 沿用上一门的预算）；成对**相同**才加一。
      //   ⚠️ 比的是课号+班号，不是整条地址：现场同一门课每节 `chapterId` 都变（`.workbuddy/b71-shape.log`）。
      //   ⚠️ 只读到一半 → 不许塌进「不是这门课」（§2 #12），保守照旧加一，上限不能被读不出拆掉。
      var goneKey = old ? urlCourseKey(old.studyHref) : null;
      var backKey = urlCourseKey(url);
      var sameCourse = (goneKey && goneKey.ok && backKey.ok)
        ? (goneKey.courseId === backKey.courseId && goneKey.clazzId === backKey.clazzId)
        : null;
      var cameBack = !!(old && old.awayAt && old.studyHref && sameCourse !== false &&
        (now - (Number(old.studyAt) || 0)) <= STUDY_AWAY_WINDOW_MS);
      // 队列 #295：先把「这一趟谁送的」从**旧账**上读下来，再重写这一枚 —— 顺序反了就读不到自报了。
      // 读出来之后这一格作废（一次自报只领一次功劳），否则下一次**别人**送回来会复用同一枚凭据。
      var delivered = old ? studyDeliveredBy(old, url, now) : 'none-on-record';
      tabStudyMemory[tabId] = {
        studyHref: url,
        studyAt: now,
        awayAt: 0,
        rescues: sameCourse === false ? 0 : before + (cameBack ? 1 : 0),
        selfReturnAt: 0,
        selfReturnHref: ''
      };
      if (cameBack) {
        // ⚠️ 这一发只能由后台说：页面在 `study displaced, going back` 那一格里是**先发言再导航**的，
        //    真导航把上一页那条 postMessage 掐掉（同一族的既有记录见 `src/page/64-tasks-loop.js` 里
        //    omitoneDone/omitoneWhy 那两句），于是「自己把被顶下线那一页送回章节」这件事在日志环里
        //    查无此事 —— 现场 2026-12-20 实测：台账里 `rescues` 已经 2，环里 `study displaced` 一条没有，
        //    而同一条链路上**不导航**的那一支（`gave up`）照样落得了地。差别只在导航。
        //    这一格活得过导航，所以由这里补一条**另一个名字**的账（⛔ 不共用 `going back`，免得数话时两拨混成一拨）。
        //    ⚠️ 批次 473（队列 #282）：这一格**只证「回来了」**，不证「是谁送的」—— 插件自己送回那一发写在页面侧、
        //    正常被这次导航掐掉，SW 这头没有任何读得回来的凭据（`tabs.onUpdated` 只给地址，不给起因）。
        //    所以正文里⛔ 不许写"是插件把它送回去的"那一类主语断言：那是把"我们大概率做过"说成"这一格证得到"。
        //    数值照旧加一，不是疏忽而是语义 —— `rescues` 记的是「离开学习页之后又回来」那一趟，
        //    同一门课内被站点连弹两次本来就该停手交给人（AGENTS §2 #13 的账跟着真事件走，⛔ 按"谁送的"归零）。
        submitWatchdogLog('warn', 'study displaced, back on study page', {
          rescues: before + 1,
          // 加这一笔的依据：成对认出同一门课才算走回来；读不出也要说话，⛔ 静默按「同一门」记账（§2 #12）
          courseMatch: sameCourse === true ? 'same' : 'unreadable',
          // 队列 #295：这一趟的**起因**那一格（五态各占一格，⛔ 压成两态）。它只说话，不参与上面的数值。
          deliveredBy: delivered,
          selfReturnAgeMs: (old && Number(old.selfReturnAt) > 0) ? Math.max(0, now - Number(old.selfReturnAt)) : -1,
          awayMs: now - (Number(old.awayAt) || now),
          href: String(url).slice(0, 90),
          spokeFrom: 'worker',
          hint: '这一枚标签页刚才被推到了没有课程结构的地址，现在又回到了同一门课的学习页（课号+班号成对相同，' +
            '还是那一枚标签页）。' +
            (delivered === 'self-declared'
              ? '⚠️ 这一趟**有自报**：页面在导航前一拍把「这一枚我要自己送回去」写进了这本账、后台答「记上了」它才走，' +
                '所以 `deliveredBy=self-declared` 这一格证得到是插件送回学习页的（不是站点弹回来的）。'
              : '⚠️ 这一格只证「回来了」，不证「是谁把它送回来的」（`deliveredBy=' + delivered + '`）：' +
                '插件自己那一发写在页面侧，走的是会被这次导航掐掉的那一跳，所以账上没有／对不上／过期' +
                '都只说明**这一格没拿到凭据**，⛔ 都不读成「是站点或用户送的」—— 看到这条也不等于插件动过手。') +
            '它定的那一趟「正在回去」真发生过（⛔ 这一格不写页面那句的英文原名：' +
            '正文里的裸子串会被按名字数话的尺一起数进去，AGENTS §2 #22）',
          everyMs: 0
        });
      }
      pruneTabStudyMemory();
      persistTabStudyMemory();
      return;
    }
    if (old && old.studyHref && !old.awayAt) {
      old.awayAt = now;   // 第一次被顶走才记时刻
      persistTabStudyMemory();
    }
  }

  /**
   * 四态判定（纯函数，`tools/integration-test.js` 把它从本文件里取出来真跑）：
   *   go-back             这一枚刚才在刷课、现在没有别的学习页占着、也没到自愈上限 → 可以在**同一枚标签页内**回去
   *   another-study-tab   另一枚学习页还活着 → 绝不能导航（AGENTS §2 #15：新开等于把前一枚顶下线）
   *   rescue-cap          自己回去过两次还被顶下来 → 交给人的那一格，别再打转
   *   never-study         台账里压根没有这一枚（SW 起来之后它一次都没进过学习页）→ 那是用户自己开的页
   *   study-too-long-ago  上一次刷课早已超出时间窗 → 不回去，但也**不许**说成「从来没刷过」
   *   others-unknown      数不出账号里有几枚学习页 → **不导航**（回去就等于新开，会把另一门顶下线）
   */
  function studyRescueVerdict(memory, otherStudyTabs, now) {
    var m = memory || {};
    var studyAt = Number(m.studyAt) || 0;
    var awayAt = Number(m.awayAt) || 0;
    var rescues = Number(m.rescues) || 0;
    var others = Number(otherStudyTabs);
    // ⚠️ 「数不清有几枚」单独占一格，而且**数不清就不许导航**。这里fail-open 的后果比别处重：
    //    把同一枚标签页送回去 = 账号下同时两枚学习页 = 站点把**另一门**顶下线（AGENTS §2 #15，
    //    2026-11-16 现场就是用户那句「连续开两个课程有一个会被顶下去」）。
    //    所以脏值/负数不能归 0（那等于"确认没有别的学习页"），只能交回调用方说老话。
    var othersUnreadable = !Number.isFinite(others) || others < 0;
    var out = {
      wasStudy: false,
      studyHref: '',
      studyAgeMs: studyAt > 0 ? Math.max(0, now - studyAt) : -1,
      awayMs: awayAt ? Math.max(0, now - awayAt) : 0,
      otherStudyTabs: othersUnreadable ? -1 : others,
      rescues: rescues,
      mayRescue: false,
      reason: 'never-study'
    };
    if (!m.studyHref || studyAt <= 0) return out;
    out.studyAgeMs = now - studyAt;
    if (out.studyAgeMs > STUDY_AWAY_WINDOW_MS) {
      out.reason = 'study-too-long-ago';
      return out;
    }
    out.wasStudy = true;
    out.studyHref = String(m.studyHref);
    if (othersUnreadable) { out.reason = 'others-unknown'; return out; }
    if (others > 0) { out.reason = 'another-study-tab'; return out; }
    if (rescues >= STUDY_RESCUE_CAP) { out.reason = 'rescue-cap'; return out; }
    out.mayRescue = true;
    out.reason = 'go-back';
    return out;
  }

  /**
   * 账本问不到时把结论改写成「读不出」那一格（纯函数，集成层取出去真跑）。
   * ⚠️ 不许让它留在 `never-study`（AGENTS §2 #12）：页面拿 `never-study` 判成
   *    「这一页压根不是插件带来的」（`_displacedStudyPagePlan` 里的 `not-ours`），
   *    而那一格**每份页面只说一次** —— SW 一睡就把人钉死在「只能自己反复手动刷新」，
   *    这正是会话任务 #176 那个死循环的形状。`memory-unreadable` 页面认不出，
   *    会落进 `unknown`：不导航，但把老地板日志留着，到点还会再问一次。
   * 已经有账（`wasStudy`）就照账说 —— 别让"这一发问不到"盖掉已经拿到的真证据。
   */
  function studyMemoryOutcome(verdict, known) {
    var out = verdict || {};
    if (known !== true && out.wasStudy !== true) out.reason = 'memory-unreadable';
    return out;
  }

  /**
   * 从一枚网址里**成对**取课程身份（纯函数，队列 #78；集成层取出去真跑）。
   *
   * 两条不是洁癖的规矩：
   * ⚠️ **必须成对来自同一枚网址**：拿别的课的 `clazzid` 配这一门的 `courseid`，两门课会被读成同一门
   *    —— 现场那个 403「您没有权限访问这个页面」就是这么造的（AGENTS §2 #12）。
   * ⚠️ **参数名两侧都认**：站点与我们自己种进 URL 的那几枚大小写会被改写（现场读回 `omitonepick`），
   *    写死 `courseId` 就在 `courseid` 那一档恒读不出（AGENTS §2 #12 同一族）。
   * 只拿到一半 → `ok:false`，那一格单独说话，**不许塌进「不是这门课」**（§2 #12）。
   */
  function urlCourseKey(url) {
    var out = { ok: false, courseId: '', clazzId: '' };
    var s = String(url || '');
    var q = s.indexOf('?');
    if (q < 0) return out;
    var pairs = s.slice(q + 1).split(/[&#]/);
    for (var i = 0; i < pairs.length; i += 1) {
      var eq = pairs[i].indexOf('=');
      if (eq <= 0) continue;
      var name = pairs[i].slice(0, eq).toLowerCase();
      var value = pairs[i].slice(eq + 1, eq + 1 + COURSE_ID_MAX);
      if (!value) continue;
      if (name === 'courseid') out.courseId = value;
      else if (name === 'clazzid') out.clazzId = value;
    }
    out.ok = !!(out.courseId && out.clazzId);
    return out;
  }

  /**
   * 同课「刷课 + 考试」四态判定（纯函数，队列 #78；集成层取出去真跑）。
   *   no-exam       账号里没有别的考试/作业页 → 不管，也不用说话
   *   other-course  有考试页，但课号+班号成对**不同** → 允许并行（用户口径：刷课和考试不冲突）
   *   same-course   有考试页与这一门**成对上同一堂课** → 只有这一格算数，才该拦
   *   unreadable    这一门自己的身份读不出，或某枚考试页只给出一半 → 不拦，但要说（§2 #12）
   * ⚠️ 顺序：`same-course` 排在 `unreadable` **之前** —— 硬证据不能被"另一枚读不出"盖掉；
   *    反过来「读不出」永远不许塌进 `other-course`（那等于替用户宣布"不同课，放心并行"）。
   * ⚠️ 自己那一枚必须排掉：学习页里嵌的 work iframe 不改顶层地址，但哪天考试在同一枚标签页里
   *    以顶层网址打开时，不排掉就会把「我在考试」读成「别处有人在考这门课」，然后自己拦自己。
   */
  function sameCourseExamVerdict(selfUrl, tabs, selfTabId) {
    var self = urlCourseKey(selfUrl);
    var list = Array.isArray(tabs) ? tabs : [];
    var out = {
      cell: 'no-exam', examTabs: 0, sameTabs: 0, halfKnown: 0,
      blocks: false, says: false, selfKnown: self.ok === true,
      selfCourseId: self.courseId, selfClazzId: self.clazzId
    };
    for (var i = 0; i < list.length; i += 1) {
      var t = list[i] || {};
      if (t.id === selfTabId) continue;
      var u = String(t.url || '');
      if (!EXAM_URL_RE.test(u)) continue;
      out.examTabs += 1;
      var key = urlCourseKey(u);
      if (!key.ok) { out.halfKnown += 1; continue; }
      if (!self.ok) continue;
      if (key.courseId === self.courseId && key.clazzId === self.clazzId) out.sameTabs += 1;
    }
    if (out.sameTabs > 0) { out.cell = 'same-course'; out.blocks = true; out.says = true; return out; }
    if (out.examTabs === 0) return out;
    if (out.halfKnown > 0 || !self.ok) { out.cell = 'unreadable'; out.says = true; return out; }
    out.cell = 'other-course';
    return out;
  }

  // ── 批次 97：课程首页进度探针 ──────────────────────────────────────────────
  // 为什么在后台问：用户中心那张卡片只有 6/38 门写了「任务点进度 a/b」（2026-11-17 现场实量，
  // 台账 notes/census-97-full.md），剩下 32 门在换课挑选里全是**盲进** —— 进错一门不只是白跑，
  // 还把它的课号记进 6 小时黑名单（`omitoneDone`），于是"这一门一直没刷"过几周也看不出来。
  // 课程首页自己把进度写得更细，而跨域带 cookie 的 fetch 只有 SW 这里能成（AGENTS §2 #11）。

  // ⚠️ 地址在**这里**拼，页面只许交课号与班号：改成页面传整条地址，等于给任意网页开一个
  //    「带着用户 cookie 去 fetch 任意 URL」的原语（AGENTS §2 #4「构造只许一处真源」同一族）。
  var COURSE_HOME_BASE = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse';
  var COURSE_ID_RE = /^\d{1,12}$/;
  var COURSE_PROBE_LIMIT = 40;          // 一轮最多问几门（现场最大的账号 38 张卡片）
  var COURSE_PROBE_FETCH_MS = 12000;    // 单页 fetch 上限（实测 100~230ms，最厚那页 39 万字）
  var COURSE_PROBE_BUDGET_MS = 20000;   // 整轮预算：超了把没问到的记成 skip，换课不许被探针拖死
  var COURSE_PROBE_BODY_MAX = 1500000;  // 单页正文上限（实测最大 395KB，留四倍余量）

  /**
   * 课程首页 HTML → 这一门还要不要刷（纯函数；38 门现场全量对账见 notes/census-97-full.md）。
   * ✅ 集成层 `[25]`（`tools/integration-test.js`）把本函数**从本文件取出去真跑**六格真值表与
   *   判定顺序（含「`X/Y` 必须先于逐行 class」「`0 / 0` 不是已完成」「求和不是数格子」），
   *   改这里的顺序会当场红 —— 别抄一份进测试，那份不会跟着变。
   *
   * 判法只有这六格（AGENTS §2 #12：「读不出」必须单独占一格，不许被压进「已完成」）：
   *   need        还要刷 —— 站点自己说没完成
   *   done        已完成 —— X===Y>0，或老模板每一行都打了勾
   *   nopoints    这一门压根没有任务点（站点写「0 /0」而目录不空）—— **不等于刷完了**
   *   empty       站点原话「暂无章节内容」，那是真没内容（实测 len 恒 16566）
   *   blocked     进不去 / 拼不出进课那一跳（403、要登录、没有 enc、没有可点章节）
   *   unreadable  以上都不闭合 —— 交给目录判，绝不猜成已完成
   *
   * ⚠️ 顺序就是判据，不许重排（与技能 course-entry.expr 同一口径）：
   *   · 「已完成任务点 X/Y」必须**先于**逐行 class 那两格 —— 新模板两种信号都有，
   *     中间插进去会把 63/63 那一类读成别的（AGENTS §2 #5 同一族）；
   *   · 老模板的 class 只在「已完成行 + 进行中行 = 可点章节数」这一分解**闭合**时才当结论
   *     （现场 7 门老模板 7/7 闭合），不闭合就是读不出 —— 分解不成立还照 class 报已完成，
   *     正是把"这一门没刷"说成"这一门刷完了"的那条路。
   */
  function classifyCourseHome(html) {
    var b = typeof html === 'string' ? html : '';
    var out = { verdict: 'unreadable', why: '', jobs: '', jobsDone: -1, jobsAll: -1, yi: 0, yiCells: 0,
      toOld: 0, doneRows: 0, progRows: 0, len: b.length };
    if (!b) { out.why = 'empty-response'; return out; }
    // 403「很抱歉，您没有权限访问这个页面」多半是我们自己参数配错（AGENTS §2 #12）——
    // 课号班号必须成对来自同一张卡片，所以这一格的名字直接点名去查那一处，别推给站点。
    if (/很抱歉，您没有权限访问这个页面/.test(b)) { out.verdict = 'blocked'; out.why = 'server-denied-check-own-clazzid'; return out; }
    if (/请登录|passport2/.test(b) && b.length < 3000) { out.verdict = 'blocked'; out.why = 'need-login'; return out; }
    // 卡片没有结束日期时，站点自己的课程首页仍会写「课程已结束」——这比任何任务点计数都硬。
    if (/课程已结束/.test(b)) { out.verdict = 'ended'; out.why = 'site-says-course-ended'; return out; }
    var toOlds = b.match(/toOld\('(\d+)',\s*'(\d+)',\s*'(\d+)'(?:,\s*(\d+))?\)/g);
    out.toOld = toOlds ? toOlds.length : 0;
    out.doneRows = b.split('icon_yiwanc').length - 1;
    out.progRows = b.split('catalog_jindu').length - 1;
    // ⚠️ `catalog_points_yi` 是**每行目录都带一个**的 span，里面才是数字：数出现次数等于数行数，
    //    现场数据结构那门出现 5 次、每次都是 0 —— 老口径把它当"N 个待完成任务点"会凭空造出进度。
    var yiRe = /catalog_points_yi[^>]*>\s*(\d+)\s*</g, cell, cells = 0;
    while ((cell = yiRe.exec(b))) { cells++; out.yi += Number(cell[1]) || 0; }
    out.yiCells = cells;
    var jm = b.replace(/<[^>]+>/g, ' ').match(/已完成任务点[:：]?\s*(\d+)\s*\/\s*(\d+)/);
    if (jm) { out.jobs = jm[1] + '/' + jm[2]; out.jobsDone = Number(jm[1]); out.jobsAll = Number(jm[2]); }
    if (/暂无章节内容/.test(b)) { out.verdict = 'empty'; out.why = 'site-says-no-catalog'; return out; }
    // `enc` 是站点服务端按课算的那一串，进章节那一跳（`transfer?…&refer=<带 enc 的 studentstudy>`）
    // 少它就 404（AGENTS §2 #10）—— 拿不到就说「进不去」，别说「没内容」。
    if (!/var\s+enc\s*=\s*"[0-9a-f]+"/.test(b)) { out.verdict = 'blocked'; out.why = 'no-enc'; return out; }
    if (out.toOld === 0) { out.verdict = 'blocked'; out.why = 'no-clickable-node'; return out; }
    if (jm) {
      if (out.jobsAll > out.jobsDone) { out.verdict = 'need'; out.why = 'jobs'; return out; }
      // 「0 /0」+ 目录不空：站点说这门没有任务点。它和"全做完了"是两件事 ——
      // 数据结构实测 jobs=0/0、5 个可点章节、6 行进行中，按"已完成"记就等于永久不再进门。
      if (out.jobsAll === 0) { out.verdict = 'nopoints'; out.why = 'zero-task-points'; return out; }
      out.verdict = 'done'; out.why = 'jobs-all-done'; return out;
    }
    if (out.yi > 0) { out.verdict = 'need'; out.why = 'row-pending-points'; return out; }
    if (out.doneRows + out.progRows === out.toOld) {
      if (out.progRows > 0) { out.verdict = 'need'; out.why = 'rows-in-progress'; return out; }
      out.verdict = 'done'; out.why = 'rows-all-checked'; return out;
    }
    out.why = 'no-signal-closes';
    return out;
  }

  /** 探针读到的是**字节流** —— `readLimited` 交回 Uint8Array，不是字符串。
   *   直接把字节交给 `String()` 得到的是「60,33,68,79…」（逗号分隔的数字），
   *   于是每一门都被读成「进不去」，而站点其实回了整页 HTML（AGENTS §2 #2 同族：
   *   拿回来的东西要先认「这是不是我要的那一格」，再拿去判）。 */
  function decodeCourseHomeBody(bytes) {
    try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { return ''; }
  }

  /** 问一门课：抓它自己的课程首页，交回判定。任何一条路径都带超时（AGENTS §2 #2）。 */
  function probeCourseHome(item) {
    var url = COURSE_HOME_BASE + '?courseid=' + item.cid + '&clazzid=' + item.clazz + '&ut=s';
    return timedFetch(url, { credentials: 'include' }, COURSE_PROBE_FETCH_MS, function (response) {
      return readLimited(response, COURSE_PROBE_BODY_MAX).then(function (bytes) {
        var v = classifyCourseHome(decodeCourseHomeBody(bytes));
        v.cid = item.cid;
        v.clazz = item.clazz;
        v.http = response.status;
        // 非 200 而正文里又没有任何认识的信号 → 那是**进不去**，不是「读不出」，别混格
        if (response.status !== 200 && v.verdict === 'unreadable') { v.verdict = 'blocked'; v.why = 'http-' + response.status; }
        return v;
      });
    }).then(function (r) {
      if (r && r.verdict) return r;
      // 压根没拿到回话（超时 / 网络断 / 正文没读完）—— 这是「读不出」，不是站点说「进不去」，
      // 两者格位不同（AGENTS §2 #12）：读不出照旧许进门让目录判，进不去才排到最后。
      return { cid: item.cid, clazz: item.clazz, verdict: 'unreadable', why: String((r && r.code) || 'no-response'),
        http: Number(r && r.status) || 0, len: 0, jobs: '', jobsDone: -1, jobsAll: -1, yi: 0, yiCells: 0,
        toOld: 0, doneRows: 0, progRows: 0 };
    });
  }

  /**
   * 串行问一批（AGENTS §2 #15：同一账号一次只许有一枚学习页 —— 探针只 fetch HTML，
   * 一导航都不做，所以现场那枚正在播的学习页一点也不会被碰）。
   * payload 只认 `{list:[{cid,clazz}]}`，别的键一律拒：这一发带着用户 cookie 出门。
   */
  function courseHomeProbe(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.list) ||
      !payload.list.length) return failure('invalid_payload', "只收 {list:[{cid,clazz}]}");
    var topKeys = Object.keys(payload);
    for (var t = 0; t < topKeys.length; t++) if (topKeys[t] !== 'list') return failure('invalid_payload', '多了不认识的键：' + topKeys[t]);
    var want = [];
    for (var i = 0; i < payload.list.length; i++) {
      var it = payload.list[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) return failure('invalid_payload', '第 ' + i + ' 条不是对象');
      var ik = Object.keys(it);
      for (var q = 0; q < ik.length; q++) if (ik[q] !== 'cid' && ik[q] !== 'clazz') return failure('invalid_payload', '第 ' + i + ' 条多了不认识的键：' + ik[q]);
      var cid = String(it.cid === null || it.cid === undefined ? '' : it.cid);
      var clazz = String(it.clazz === null || it.clazz === undefined ? '' : it.clazz);
      // 必须是纯数字，而且**成对**：拿别的课的班号拼进去，站点直接回 403（AGENTS §2 #12）
      if (!COURSE_ID_RE.test(cid) || !COURSE_ID_RE.test(clazz)) return failure('invalid_payload', 'courseid/clazzid 必须是纯数字');
      if (want.length < COURSE_PROBE_LIMIT) want.push({ cid: cid, clazz: clazz });
    }
    var dropped = payload.list.length - want.length;
    var startedAt = Date.now();
    var rows = [];
    function step() {
      if (rows.length >= want.length) return rows;
      if (Date.now() - startedAt > COURSE_PROBE_BUDGET_MS) {
        for (var j = rows.length; j < want.length; j++) {
          rows.push({ cid: want[j].cid, clazz: want[j].clazz, verdict: 'skip', why: 'budget', len: 0,
            jobs: '', jobsDone: -1, jobsAll: -1, yi: 0, yiCells: 0, toOld: 0, doneRows: 0, progRows: 0, http: 0 });
        }
        return rows;
      }
      return probeCourseHome(want[rows.length]).then(function (row) { rows.push(row); return step(); });
    }
    return Promise.resolve().then(step).then(function (rs) {
      return { success: true, rows: rs, asked: want.length, dropped: dropped, ms: Date.now() - startedAt };
    });
  }


  function isPopup(sender) {
    return popupVerdict(sender).trusted === true;
  }
  /**
   * 「这条消息是不是自家设置弹窗发来的」，并把**不成立时缺了哪一样**一起交出来。
   *
   * 只用两样稳定的证据：`sender.id` 是扩展自己 + `sender.url` 逐字是本扩展的
   * `popup/popup.html`（允许查询串与 `#锚点`）。这两样都由浏览器按**发消息的那个文档**填，
   * 网页改不成我们的源；而 popup.html 不在 `web_accessible_resources` 里，
   * 网页也既进不到这个源、没法把它嵌进 iframe。
   *
   * 故意**不**用下面这些当身份证据（2026-11-12 同学机器：从图标点开弹窗也报
   * 「没认出这是设置弹窗」，作者这台机器同一个包却正常 —— 差的全是形状，不是代码）：
   *   · `sender.tab` / `sender.tab.url`：它说的是"当前活动标签页"，不是发消息的文档。
   *     握着 `activeTab` 时弹窗一打开它就带着学习通页面，握着 `tabs` 时才看得见 URL，
   *     两个字段在不在、指向谁，全看浏览器版本与打开方式；
   *   · `sender.frameId`：部分版本给弹窗压根不带这个字段，所以只在它是**数字且非 0** 时才拒。
   */
  function popupVerdict(sender) {
    if (!sender) return { trusted: false, reason: 'sender-missing' };
    if (sender.id !== chrome.runtime.id) return { trusted: false, reason: 'id-mismatch:' + String(sender.id || '') };
    if (!sender.url) return { trusted: false, reason: 'url-missing' };
    if (typeof sender.frameId === 'number' && sender.frameId !== 0) {
      return { trusted: false, reason: 'frame:' + sender.frameId };
    }
    // **不看 `sender.tab.url`**。它说的是"当前活动标签页"，不是发消息的那个文档：
    // 本扩展申请了 `activeTab`，弹窗一打开浏览器就把活动页挂进 `sender.tab`（学习通页面），
    // 拿它当身份证据必然误判 —— 2026-11-12 同学机器从图标点开弹窗也报「没认出这是设置弹窗」，
    // 而作者这台机器同一个包正常，差的就是这个字段在不在。
    // 去掉它不降低安全性：`sender.id` 与 `sender.url` 都是浏览器按发送文档填的，
    // 网页改不成我们的源，而 popup.html 不在 `web_accessible_resources` 里、也没法被网页嵌。
    var base = chrome.runtime.getURL('popup/popup.html');
    var url = String(sender.url).split('#')[0];
    if (url === base || url.indexOf(base + '?') === 0) return { trusted: true, reason: '' };
    return { trusted: false, reason: 'url-mismatch:' + url.replace(/^chrome-extension:\/\/[^/]+/, '') };
  }
  /**
   * 拒绝时带回「缺的是哪一样」，形如 `popup-deny:frame:3` / `page-deny:url-mismatch:/x.html`。
   *
   * 为什么要它：`forbidden_sender` 在界面上只会翻成一句「没认出这是设置弹窗」，
   * 同学机器上就是这么卡住的 —— 而到底是 `frameId`、`tab.url` 还是 URL 本身对不上，
   * 从外面一个字都读不出来，只能来回猜。这串进日志，用户复制日志就能发出来。
   * 只放形状，不放配置内容、也不放密钥。
   */
  function denyDetail(verdict, sender) {
    var ours = !!(sender && typeof sender.url === 'string'
      && sender.url.indexOf(chrome.runtime.getURL('')) === 0);
    return (ours ? 'popup-deny:' : 'page-deny:') + ((verdict && verdict.reason) || 'unknown');
  }
  // 学习通换章节走的是 pushState：**同一个文档、同一份已注入的脚本**，
  // 而 `sender.url` 冻结在脚本注入那一刻（旧章节），`tab.url` 与 `sender.tab.url` 已是新章节。
  // 实测（2026-11-11 毛概 9000049540→9000049541）：原来那条 `sender.url !== tab.url` 一失配，
  // 这一页从此永久 scope:'none' —— 不答题、不写日志、状态面板不动，
  // 用户看到的「论述题直接卡住」「毛概这一节一直不行」就是它，不是题型的问题。
  // 放宽只放这一种形状，三条同时成立才算：
  //   ① 浏览器实时给出的 sender.tab.url 与 tabs.get 逐字相等（标签页记录自洽，页面伪造不了）；
  //   ② 两边同源；③ 两边都是学习通页面。
  // 验证码那一支不需要另加闸：它只在 `!isChaoxingUrl(tab.url)` 时走到，
  // 而条件 ③ 要求两边都是学习通 —— URL 一对不上这里就返回 null，grant 仍是按 URL 逐字授权。
  function sameDocumentSwitch(sender, tab) {
    if (!sender.tab || sender.tab.url !== tab.url) return false;
    var from = policy.httpUrl(sender.url);
    var to = policy.httpUrl(tab.url);
    if (!from || !to || from.origin !== to.origin) return false;
    return policy.isChaoxingUrl(sender.url) && policy.isChaoxingUrl(tab.url);
  }
  function liveSenderTab(sender) {
    if (!sender || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab
      || !Number.isInteger(sender.tab.id) || !policy.httpUrl(sender.url)) return Promise.resolve(null);
    return chromeCall(chrome.tabs, 'get', [sender.tab.id]).then(function (tab) {
      if (!tab || tab.pendingUrl || !policy.httpUrl(tab.url)) return null;
      if (sender.url === tab.url || sameDocumentSwitch(sender, tab)) return tab;
      return null;
    }).catch(function () { return null; });
  }
  function pageScope(sender) {
    var tabId = sender && sender.tab && sender.tab.id;
    var epoch = tabEpochs[tabId] || 0;
    return liveSenderTab(sender).then(function (tab) {
      if (!tab || (tabEpochs[tabId] || 0) !== epoch) return { success: true, scope: 'none' };
      if (policy.isChaoxingUrl(tab.url)) return { success: true, scope: 'study', tab: tab };
      return serialGrant(function () {
        return storageGet('session', grantKey(tab.id)).then(function (stored) {
          var grant = stored && stored[grantKey(tab.id)];
          if ((tabEpochs[tabId] || 0) === epoch && grant && grant.url === tab.url && grant.expiresAt > Date.now()) {
            return { success: true, scope: 'captcha', expiresAt: grant.expiresAt, tab: tab };
          }
          return { success: true, scope: 'none' };
        });
      });
    });
  }
  function manageGrant(payload, grant) {
    payload = payload || {};
    if (!Number.isInteger(payload.tabId) || payload.tabId < 0 || !policy.httpUrl(payload.url)
      || policy.isChaoxingUrl(payload.url)) return Promise.resolve(failure('invalid_tab'));
    var epoch = tabEpochs[payload.tabId] || 0;
    return serialGrant(function () {
      return chromeCall(chrome.tabs, 'get', [payload.tabId]).then(function (tab) {
        if (!tab || !tab.active || tab.pendingUrl || tab.url !== payload.url
          || (tabEpochs[payload.tabId] || 0) !== epoch) return failure('tab_changed');
        if (!grant) return removeGrant(tab.id).then(function () { return { success: true, scope: 'none' }; });
        var expiresAt = Date.now() + GRANT_MS;
        var stored = {};
        stored[grantKey(tab.id)] = { url: tab.url, expiresAt: expiresAt };
        return storageSet('session', stored).then(function () {
          if ((tabEpochs[tab.id] || 0) !== epoch) return removeGrant(tab.id).then(function () { return failure('tab_changed'); });
          return { success: true, scope: 'captcha', expiresAt: expiresAt };
        });
      });
    });
  }
  function getConfig() {
    return storageGet('local', 'config').then(function (stored) {
      var config = stored && stored.config;
      return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
    });
  }
  function patchConfig(payload, role) {
    payload = payload || {};
    var validation = policy.validatePatch(payload.patch, role);
    if (!validation.success) return Promise.resolve(validation);
    if (payload.expectedFingerprint !== undefined && typeof payload.expectedFingerprint !== 'string') {
      return Promise.resolve(failure('invalid_fingerprint'));
    }
    var task = configQueue.then(function () {
      return getConfig().then(function (current) {
        if (payload.expectedFingerprint !== undefined && payload.expectedFingerprint !== policy.configFingerprint(current)) {
          return failure('stale_config');
        }
        var next = Object.assign({}, current, payload.patch);
        delete next.forceLearn;
        delete next.playbackRate;
        if (payload.patch.apiConnectionFailed === false && !Object.prototype.hasOwnProperty.call(payload.patch, 'apiConnectionError')) {
          delete next.apiConnectionError;
        }
        return storageSet('local', { config: next }).then(function () { return { success: true, config: next }; });
      });
    });
    configQueue = task.catch(function () {});
    return task;
  }

  // One deadline covers headers AND streamed body, even if a mock/server ignores AbortSignal.
  function timedFetch(url, options, timeoutMs, consume) {
    var controller = new AbortController();
    options.signal = controller.signal;
    var timer, status;
    var deadline = new Promise(function (resolve) {
      timer = setTimeout(function () {
        controller.abort();
        var result = failure('timeout', '请求超时 —— 网络不通或服务商长时间无响应');
        if (status !== undefined) result.status = status;
        resolve(result);
      }, timeoutMs);
    });
    var work = Promise.resolve().then(function () { return fetch(url, options); }).then(function (response) {
      status = response.status;
      return consume(response);
    }).catch(function () {
      var result = failure('fetch_failed', '网络不通或响应异常');
      if (status !== undefined) result.status = status;
      return result;
    });
    return Promise.race([deadline, work]).then(function (result) {
      clearTimeout(timer);
      // Cancel unread bodies too (non-2xx, rejected MIME/length, forbidden redirects).
      controller.abort();
      return result;
    });
  }
  function timeoutOf(value, fallback, max) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(value, max) : fallback;
  }
  function readLimited(response, limit) {
    var length = response.headers.get('Content-Length');
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
      return Promise.reject(new Error('body too large'));
    }
    if (!response.body || typeof response.body.getReader !== 'function') return Promise.reject(new Error('stream unavailable'));
    var reader = response.body.getReader();
    var chunks = [], size = 0;
    function read() {
      return reader.read().then(function (part) {
        if (part.done) {
          var bytes = new Uint8Array(size), offset = 0;
          chunks.forEach(function (chunk) { bytes.set(chunk, offset); offset += chunk.length; });
          return bytes;
        }
        size += part.value.byteLength;
        if (size > limit) {
          try { Promise.resolve(reader.cancel()).catch(function () {}); } catch (e) {}
          throw new Error('body too large');
        }
        chunks.push(part.value);
        return read();
      });
    }
    return read();
  }
  function apiFetch(payload) {
    payload = payload || {};
    if (!policy.httpUrl(payload.url)) return Promise.resolve(failure('invalid_url'));
    if (payload.headers != null && (typeof payload.headers !== 'object' || Array.isArray(payload.headers))) return Promise.resolve(failure('invalid_headers'));
    return timedFetch(payload.url, { method: payload.method || 'POST', headers: payload.headers || {},
      body: payload.body == null ? undefined : String(payload.body), credentials: 'omit', redirect: 'error' },
    timeoutOf(payload.timeoutMs, 30000, 90000), function (response) {
      return readLimited(response, 8 * 1024 * 1024).then(function (bytes) {
        var text = new TextDecoder().decode(bytes), data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) {}
        return { success: response.ok, status: response.status, statusText: response.statusText, text: text, data: data };
      });
    });
  }
  function bytesBase64(bytes) {
    var parts = [];
    for (var i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)));
    return btoa(parts.join(''));
  }
  function fetchImage(payload, scope) {
    payload = payload || {};
    var url = policy.httpUrl(payload.url);
    if (!url) return Promise.resolve(failure('invalid_url'));
    var origin = new URL(scope.tab.url).origin;
    if (scope.scope === 'captcha' && url.origin !== origin) return Promise.resolve(failure('forbidden_origin'));
    return timedFetch(url.href, { credentials: 'include', redirect: scope.scope === 'captcha' ? 'error' : 'follow' },
    timeoutOf(payload.timeoutMs, 60000, 60000), function (response) {
      if (!response.ok) return { success: false, status: response.status, error: '验证码图片拉取失败（HTTP ' + response.status + '）—— 将自动换图重试' };
      var finalUrl = policy.httpUrl(response.url);
      if (!finalUrl || (scope.scope === 'captcha' && finalUrl.origin !== origin)) return failure('forbidden_origin');
      var mime = String(response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      if (IMAGE_TYPES.indexOf(mime) === -1) return failure('invalid_image_type');
      return readLimited(response, IMAGE_LIMIT).then(function (bytes) {
        return { success: true, dataUrl: 'data:' + mime + ';base64,' + bytesBase64(bytes) };
      }).catch(function () { return { success: false, status: response.status, error: '验证码图片内容不可用或体积超限 —— 将自动换图重试' }; });
    });
  }
  function captchaRequest(payload, sender) {
    if (!payload || Object.keys(payload).some(function (key) { return key !== 'image'; })) return Promise.resolve(failure('invalid_payload'));
    return getConfig().then(function (config) {
      if (config.enableCaptcha === false) return failure('captcha_disabled');
      var request;
      try { request = self.OmitoneCaptcha.buildRequest(config, payload.image); }
      catch (error) { return failure('invalid_captcha', errorText(error)); }
      // Recheck after asynchronous config reads; expired/navigated tabs do not get an API call.
      return pageScope(sender).then(function (current) {
        if (current.scope !== 'study' && current.scope !== 'captcha') return failure('forbidden_sender');
        return apiFetch(request).then(function (response) {
          if (!response.success) {
            // 带上目标主机：401/404 到底是哪家厂商收的请求，以前日志里一个字都没有，
            // 用户只会看到「请求失败（401）」而去反复核对密钥抄没抄错。
            var host = '';
            try { host = new URL(request.url).host; } catch (eHost) {}
            return { success: false, status: response.status,
              error: '验证码识别请求失败（' + (response.status || response.code || '网络不通') +
                '，目标 ' + (host || '未知主机') + '）—— 将自动重试' };
          }
          return self.OmitoneCaptcha.parseResponse(config, response.data);
        });
      });
    });
  }
  function route(message, sender) {
    message = message || {};
    if (message.type === 'ping') return Promise.resolve({ success: true, time: Date.now(), startedAt: startedAt });
    if (message.type === 'runtime_log_append' || message.type === 'runtime_log_clear') return runtimeLogs.handle(message, sender);
    var verdict = popupVerdict(sender);
    var popup = verdict.trusted === true;
    if (message.type === 'grant_captcha' || message.type === 'revoke_captcha') {
      return popup ? manageGrant(message.payload, message.type === 'grant_captcha')
        : Promise.resolve(failure('forbidden_sender', denyDetail(verdict, sender)));
    }
    return (popup ? Promise.resolve({ scope: 'popup' }) : pageScope(sender)).then(function (scope) {
      if (message.type === 'get_page_scope') {
        var result = { success: true, scope: scope.scope === 'popup' ? 'none' : scope.scope };
        if (scope.expiresAt) result.expiresAt = scope.expiresAt;
        return result;
      }
      if (scope.scope === 'none') return failure('forbidden_sender', denyDetail(verdict, sender));
      if (message.type === 'quiz_submit_guard') {
        if (scope.scope !== 'study' || !scope.tab || !Number.isInteger(scope.tab.id)) return failure('forbidden_sender');
        var guard = message.payload;
        if (!guard || typeof guard.key !== 'string' || !guard.key.trim() || guard.key.length > 400) return failure('invalid_payload');
        return noteSubmitGuard(scope.tab.id, {
          key: guard.key.slice(0, 400),
          leaf: typeof guard.leaf === 'string' ? guard.leaf.slice(0, 40) : '',
          doc: typeof guard.doc === 'string' ? guard.doc.slice(0, 80) : ''
        });
      }
      if (message.type === 'quiz_submit_hung_seen') {
        if (scope.scope !== 'study') return failure('forbidden_sender');
        var seen = message.payload;
        if (!seen || typeof seen.key !== 'string' || !seen.key) return failure('invalid_payload');
        var seenTabId = scope.tab && Number.isInteger(scope.tab.id) ? scope.tab.id : -1;
        return withSubmitGuards(function () {
          return readSubmitHung().then(function (map) {
            if (map[seen.key]) { delete map[seen.key]; return writeSubmitHung(map); }
          }).then(function () {
            // 页面已经把本地放弃账写成功：交卷看门狗不再需要拦同一卷；
            // 若本地账之后被用户清掉，页面还能重新尝试，不会被 SW 的 24h 账挡住。
            if (seenTabId >= 0) return removeSubmitGiveUp(seenTabId, seen.key);
          }).then(function () { return { success: true }; });
        });
      }
      if (message.type === 'quiz_submit_hung_state') {
        if (scope.scope !== 'study') return failure('forbidden_sender');
        return readSubmitHung().then(function (map) {
          return {
            success: true,
            entries: Object.keys(map).map(function (key) {
              return { key: key, leaf: map[key].leaf || '', at: Number(map[key].at) || 0 };
            })
          };
        });
      }
      if (message.type === 'study_tab_state') {
        // 只读：问「这一枚标签页刚才是不是学习页、现在有几枚学习页」。不给 payload，
        // 也不回任何别的标签页的地址 —— 只回本标签页自己的历史与一个计数（批次 93）。
        if (message.payload && Object.keys(message.payload).length) return failure('invalid_payload');
        if (scope.scope !== 'study' || !scope.tab || !Number.isInteger(scope.tab.id)) return failure('forbidden_sender');
        var selfTab = scope.tab;
        return chromeCall(chrome.tabs, 'query', [{ url: '*://*.chaoxing.com/*' }]).then(function (tabs) {
          var others = 0;
          (tabs || []).forEach(function (t) {
            if (t && t.id !== selfTab.id && STUDY_URL_RE.test(String(t.url || ''))) others++;
          });
          return readTabStudyMemory(selfTab.id).then(function (held) {
            var state = studyMemoryOutcome(studyRescueVerdict(held.memory, others, Date.now()), held.known);
            state.success = true;
            return state;
          });
        });
      }
      if (message.type === 'study_return_mark') {
        // 队列 #295：页面在 `_gotoUrl` **前一拍**自报「这一枚是我自己要送回学习页的」。
        // 这一发不是导航：后台绝不在这里替页面走那一步 —— 自报丢了只少一个证人，
        // 导航丢了就是批次 93 那个「被顶下线回不去」的症状（AGENTS §2 #26：装在哪一格由现场读数选）。
        // ⛔ 也不许拿它归零 `rescues`：最弱那一态至今仍读不回「不是我们送的」（批次 473 已裁）。
        var mark = message.payload;
        if (!mark || typeof mark !== 'object' || Array.isArray(mark) ||
            Object.keys(mark).length !== 1 || typeof mark.href !== 'string' ||
            !/^https?:\/\/\S{1,300}$/i.test(mark.href)) return failure('invalid_payload');
        if (scope.scope !== 'study' || !scope.tab || !Number.isInteger(scope.tab.id)) return failure('forbidden_sender');
        return markTabStudyReturn(scope.tab.id, mark.href).then(function (cell) {
          return { success: cell === 'marked', marked: cell === 'marked', cell: cell };
        });
      }
      if (message.type === 'same_course_exam') {
        // 队列 #78：只读地问「账号里有没有别的标签页正在考**这一门课**」。地址由后台自己从
        // `scope.tab.url` 读，页面一个字都不交（payload 一律拒），也不回别人的网址 ——
        // 只回一格判定与三个计数（口径同上面 `study_tab_state`，AGENTS §2 #15 那一族）。
        // ⚠️ 这一轮**只立尺不做仲裁**：`blocks` 交给页面说话，往 `_runTick` 里塞 if 是另一轮的事（§2 #8）。
        if (message.payload && Object.keys(message.payload).length) return failure('invalid_payload');
        if (scope.scope !== 'study' || !scope.tab || !Number.isInteger(scope.tab.id)) return failure('forbidden_sender');
        var examSelf = scope.tab;
        return chromeCall(chrome.tabs, 'query', [{ url: '*://*.chaoxing.com/*' }]).then(function (tabs) {
          var verdict = sameCourseExamVerdict(String(examSelf.url || ''), tabs || [], examSelf.id);
          verdict.success = true;
          return verdict;
        });
      }
      if (message.type === 'course_home_probe') {
        // 批次 97：只读地问「这几门的课程首页还剩多少任务点」。地址在后台拼（见 COURSE_HOME_BASE 上面
        // 那段注释），页面只交课号与班号；只有学习通页面（scope=study）能问，别的来源一律拒。
        if (scope.scope !== 'study') return failure('forbidden_sender');
        return courseHomeProbe(message.payload);
      }
      if (message.type === 'get_config') {
        return getConfig().then(function (config) {
          return { success: true, config: scope.scope === 'captcha' ? policy.publicConfig(config, 'captcha') : config };
        });
      }
      if (message.type === 'config_patch') {
        return scope.scope === 'popup' || scope.scope === 'study' ? patchConfig(message.payload, scope.scope) : failure('forbidden_sender');
      }
      if (message.type === 'api_fetch') return scope.scope === 'popup' || scope.scope === 'study' ? apiFetch(message.payload) : failure('forbidden_sender');
      if (message.type === 'fetch_image_dataurl') return scope.scope === 'study' || scope.scope === 'captcha' ? fetchImage(message.payload, scope) : failure('forbidden_sender');
      if (message.type === 'captcha_request' || message.type === 'captcha_fetch') {
        return scope.scope === 'study' || scope.scope === 'captcha' ? captchaRequest(message.payload, sender) : failure('forbidden_sender');
      }
      if (message.type === 'storage_set' && (scope.scope === 'study' || popup)) {
        var payload = message.payload;
        if (!payload || Object.keys(payload).length !== 1 || typeof payload.xxtRunning !== 'boolean') return failure('invalid_payload');
        return storageSet('local', { xxtRunning: payload.xxtRunning }).then(function () { return { success: true }; });
      }
      if (message.type === 'check_update' && popup) return { success: true, skipped: true };
      return failure('unknown_message');
    });
  }
  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    route(message, sender).then(sendResponse).catch(function () { sendResponse(failure('operation_failed')); });
    return true;
  });

  if (chrome.alarms && chrome.alarms.onAlarm) {
    chrome.alarms.onAlarm.addListener(function (alarm) {
      if (alarm && alarm.name === SUBMIT_ALARM) {
        tickSubmitGuards().catch(function () { armSubmitAlarmFallback(); });
      }
    });
  }
  readSubmitGuards().then(function (map) { ensureSubmitAlarm(map); }).catch(function () { armSubmitAlarmFallback(); });
})();
