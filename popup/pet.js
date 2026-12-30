// ── 四季主题 / 点击水纹 / 吉祥物角色 ──────────────────────────────────────
//
// 纯取乐，与刷课逻辑**零耦合**：不读配置、不写存储、不碰 page.js。
// 外层包 try/catch —— 任何一步出错都静默放弃，绝不能让装饰拖垮弹窗。
// 四季是**每次打开重掷**，刻意不做持久化（用户要的就是"每次都不同"）。
// 1.3.1 起：设置页（data-ui=fancy）只跑四季/水纹装饰，**不再画她**；
// 角色本体只在逗玩窗口（body.im）里现身 —— 正主在刷课页右下角（content.js）。
(function omFancy() {
  try {
    // 精简模式下整套角色逻辑不启动 —— 不是"藏起来"，是**真不跑**
    if (document.documentElement.getAttribute("data-ui") !== "fancy" && !document.body.classList.contains("im")) return;
    var timeoutHandles = new Set(), intervalHandles = new Set();
    function setTimeout(fn, ms) {
      var id = window.setTimeout(function () { timeoutHandles.delete(id); fn(); }, ms);
      timeoutHandles.add(id);
      return id;
    }
    function setInterval(fn, ms) {
      var id = window.setInterval(fn, ms);
      intervalHandles.add(id);
      return id;
    }
    var SEASONS = ["spring", "summer", "autumn", "winter"];
    var season = SEASONS[Math.floor(Math.random() * SEASONS.length)];
    document.documentElement.setAttribute("data-season", season);

    function isEcoMotion() {
      try {
        if (document.documentElement.getAttribute("data-motion") === "eco") return true;
        return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      } catch (e) { return false; }
    }
    if (isEcoMotion()) document.documentElement.setAttribute("data-motion", "eco");
    window.__omitoneSeason = season;

    function kick(el, frames, opts) {
      if (isEcoMotion()) { try { el.remove(); } catch (e) {} return; }
      try {
        var a = el.animate(frames, opts);
        a.onfinish = function () { try { el.remove(); } catch (e) {} };
      } catch (e) { try { el.remove(); } catch (e2) {} }
    }

    // ---- 常驻粒子：纯 CSS 循环，数量固定，不进 rAF ----
    var layer = document.getElementById("fxLayer");
    if (layer) {
      var count = isEcoMotion() ? 5 : 10;
      for (var i = 0; i < count; i++) {
        var p = document.createElement("i");
        var size = 3 + Math.random() * 4;
        p.style.width = size + "px";
        p.style.height = size + "px";
        p.style.left = (Math.random() * 96) + "%";
        p.style.animationDuration = (6 + Math.random() * 5) + "s";
        p.style.animationDelay = (-Math.random() * 8) + "s";
        p.style.opacity = (0.32 + Math.random() * 0.38).toFixed(2);
        if (season === "autumn") p.style.borderRadius = "40% 60% 55% 45%";
        if (season === "winter") p.style.background = "rgba(255,255,255,.88)";
        layer.appendChild(p);
      }
    }

    // ---- 点击：水纹扩散 + 季节粒子炸开 ----
    function burst(x, y, small) {
      if (isEcoMotion()) return;
      var ring = document.createElement("span");
      ring.className = "fx-ripple";
      ring.style.left = x + "px";
      ring.style.top = y + "px";
      document.body.appendChild(ring);
      kick(ring, [{ transform: "scale(.4)", opacity: .85 }, { transform: "scale(6.5)", opacity: 0 }],
        { duration: 520, easing: "cubic-bezier(.22,1,.36,1)" });

      var n = small ? 5 : 8;
      for (var k = 0; k < n; k++) {
        var s = document.createElement("span");
        s.className = "fx-spark";
        s.style.left = x + "px";
        s.style.top = y + "px";
        document.body.appendChild(s);
        var angle = (Math.PI * 2 * k) / n + Math.random() * 0.5;
        var dist = 18 + Math.random() * 16;
        kick(s, [
          { transform: "translate(0,0) scale(1)", opacity: .9 },
          { transform: "translate(" + Math.cos(angle) * dist + "px," + (Math.sin(angle) * dist + 10) + "px) scale(.3)", opacity: 0 }
        ], { duration: 700, easing: "cubic-bezier(.22,1,.36,1)" });
      }
    }

    /**
     * 摸头：冒三颗小心心。
     * 用字符画而不是素材 —— 立绘里没有"爱心"，临时加一张图反而破坏风格统一。
     */
    function heartBurst(x, y) {
      if (isEcoMotion()) return;
      for (var i = 0; i < 3; i++) {
        var h = document.createElement("span");
        h.className = "fx-heart";
        h.textContent = "♥";
        h.style.left = (x + (Math.random() - 0.5) * 14) + "px";
        h.style.top = (y - 3) + "px";
        document.body.appendChild(h);
        var dx = (Math.random() - 0.5) * 22;
        kick(h, [
          { transform: "translate(0,0) scale(.5)", opacity: 0 },
          { transform: "translate(" + dx.toFixed(0) + "px,-9px) scale(1)", opacity: 1, offset: .28 },
          { transform: "translate(" + (dx * 1.7).toFixed(0) + "px,-28px) scale(.75)", opacity: 0 }
        ], { duration: 880 + i * 130, easing: "cubic-bezier(.3,1.2,.6,1)" });
      }
    }

    var snowClicks = 0;
    var petReact = function () {};   // 由小人那段接管：点完按钮让它开心一下

    /** 冬天的"积雪整体塌落"：一整块雪从按钮顶面掉下去（不是碎末） */
    function snowSlab(btn) {
      if (isEcoMotion()) return;
      var r = btn.getBoundingClientRect();
      var slab = document.createElement("span");
      slab.className = "fx-snow";
      slab.style.left = (r.left + r.width / 2 - 15) + "px";
      slab.style.top = (r.top + 1) + "px";
      slab.style.width = "30px";
      slab.style.height = "6px";
      slab.style.borderRadius = "3px";
      document.body.appendChild(slab);
      kick(slab, [
        { transform: "translateY(0) rotate(0deg)", opacity: 1 },
        { transform: "translateY(26px) rotate(9deg)", opacity: 0 }
      ], { duration: 520, easing: "cubic-bezier(.5,0,.75,1)" });
    }

    /** 冬天的"塌雪"：从按钮下沿掉一串雪，边掉边化 */
    function spillSnow(btn) {
      if (isEcoMotion()) return;
      var r = btn.getBoundingClientRect();
      for (var i = 0; i < 7; i++) {
        var f = document.createElement("span");
        f.className = "fx-snow";
        f.style.left = (r.left + 10 + Math.random() * (r.width - 20)) + "px";
        f.style.top = (r.bottom - 2) + "px";
        document.body.appendChild(f);
        kick(f, [
          { transform: "translate(0,0) scale(1)", opacity: 1 },
          { transform: "translate(" + ((Math.random() - 0.5) * 26).toFixed(0) + "px," + (18 + Math.random() * 22).toFixed(0) + "px) scale(.45)", opacity: 0 }
        ], { duration: 700 + Math.random() * 500, easing: "cubic-bezier(.4,0,.7,1)" });
      }
    }

    /** 秋天：脚下踩出三片叶子 */
    function stepLeaves() {
      if (isEcoMotion()) return;
      var m = document.getElementById("mascot");
      if (!m) return;
      var r = m.getBoundingClientRect();
      for (var i = 0; i < 3; i++) {
        var l = document.createElement("span");
        l.className = "fx-leaf";
        l.style.left = (r.left + 6 + Math.random() * 22) + "px";
        l.style.top = (r.bottom - 6) + "px";
        document.body.appendChild(l);
        kick(l, [
          { transform: "translate(0,-14px) rotate(0deg)", opacity: 0 },
          { transform: "translate(0,0) rotate(40deg)", opacity: .9, offset: .4 },
          { transform: "translate(6px,10px) rotate(90deg)", opacity: 0 }
        ], { duration: 900, easing: "ease-out" });
      }
    }
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var hit = t.closest(".btn, .minor button, .toggle, .link-btn");
      if (!hit) return;
      var box = hit.getBoundingClientRect();
      burst(ev.clientX || (box.left + box.width / 2), ev.clientY || (box.top + box.height / 2),
        !!t.closest(".toggle, .link-btn"));

      // 四个季节，四种"点下去之后发生什么"
      if (!hit.classList.contains("btn")) return;
      try { petReact(); } catch (e) {}

      if (season === "winter") {
        snowClicks += 1;
        hit.classList.add("snow-hit");
        snowSlab(hit);      // 整块积雪骤然塌落
        spillSnow(hit);     // 再溅一把碎雪
        var m0 = document.getElementById("mascot");
        var b0 = document.getElementById("mascotBubble");
        if (m0) {
          m0.setAttribute("data-snow", String(Math.min(3, snowClicks)));
          if (snowClicks >= 3) {
            m0.setAttribute("data-pose", "happy");
            say("雪人堆好啦，玛卡巴卡 (≧∇≦)ﾉ", 2600);
          }
        }
      } else if (season === "summer") {
        hit.classList.add("sunbaked");
        var m1 = document.getElementById("mascot");
        if (m1) {
          m1.setAttribute("data-eat", "1");
          setTimeout(function () { m1.removeAttribute("data-eat"); }, 1300);
        }
      } else if (season === "autumn") {
        stepLeaves();
      }
    }, true);

    // ---- 彩蛋小人：滑下来挂边 → 挣扎攀爬 → 坐到更新栏旁 ----
    var mascot = document.getElementById("mascot");
    var bubble = document.getElementById("mascotBubble");
    if (!mascot) return;

    function pose(name) { mascot.setAttribute("data-pose", name); }

    // ── 动作序列令牌 ──────────────────────────────────────────────────
    // 同一时刻只能有一个"导演"：出场彩蛋、点击彩蛋、闲置轮换会互相抢姿势。
    // 没有令牌时，出场彩蛋的 9.5 秒定时器会把正在爬行的人一把按成"坐"，
    // 看起来就是"乱动"或"不动"。新序列一开，旧序列的定时器全部作废。
    var petSeq = 0, petBusyUntil = 0, poseTimer = null;
    function newSeq(busyMs, freezeTravel) {
      clearTimeout(poseTimer);
      poseTimer = null;
      var t = ++petSeq;
      petBusyUntil = busyMs ? Date.now() + busyMs : Date.now();
      mascot._busyUntil = petBusyUntil;
      // 读独立 translate 而非缩放后的矩形，沉浸式窗口也能停在原地。
      if (freezeTravel) {
        var travel = getComputedStyle(mascot).translate;
        mascot.style.transition = "";
        mascot.style.transform = "";
        mascot.classList.add("show");
        if (travel && travel !== "none") mascot.style.translate = travel;
        mascot.classList.remove("yawn");
        mascot.removeAttribute("data-eat");
        var art = mascot.querySelector(".pet-art");
        if (art && art.getAnimations) art.getAnimations().forEach(function (a) { a.cancel(); });
      }
      return t;
    }
    function alive(t) { return t === petSeq; }

    // ── 出场 ──
    // 1.3.1 起：出场彩蛋（1% 概率吊边攀爬、指着更新栏）随「设置页不再画她」一起拆掉 ——
    // 它的整个舞台（更新栏、显示小人按钮）都在设置页，正主搬走之后没有地方可演。

    function setPose(name, holdMs, token) {
      var t = token || newSeq((holdMs || 0) + 250, true);
      if (!alive(t)) return t;
      // 同名按钮和共用关键帧的动作（jump / surprise）都必须从头播。
      mascot.removeAttribute("data-pose");
      void mascot.offsetWidth;
      var nearTop = mascot.getBoundingClientRect().top < 16;
      if (nearTop) mascot.setAttribute("data-glyph-side", "1");
      else mascot.removeAttribute("data-glyph-side");
      pose(name);
      clearTimeout(poseTimer);
      poseTimer = null;
      if (holdMs) {
        poseTimer = setTimeout(function () {
          if (alive(t)) pose("sit");
        }, holdMs);
      }
      return t;
    }
    petReact = function () { setPose("happy", 1200); };   // 点按钮 → 开心 1.2 秒 → 回坐姿

    // 帧率治理器可能在初始化之后才降档，正在播放的 WAAPI 也必须收尾。
    function settleEcoMotion() {
      if (!isEcoMotion()) return;
      setPose("sit");
      mascot.classList.add("show");
      if (mascot.getAnimations) {
        mascot.getAnimations({ subtree: true }).forEach(function (a) { a.cancel(); });
      }
      document.querySelectorAll(".fx-ripple, .fx-spark, .fx-heart, .fx-snow, .fx-leaf").forEach(function (el) { el.remove(); });
    }
    var motionObserver = new MutationObserver(settleEcoMotion);
    motionObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    try {
      var motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      motionQuery.addEventListener("change", function () {
        if (motionQuery.matches) document.documentElement.setAttribute("data-motion", "eco");
      });
    } catch (e) {}

    // 逗玩窗口里 0.8 秒淡入落座。设置页不再画她（1.3.1 起）——
    // 正主在刷课页右下角，弹窗侧唯一能见到她的地方是「打开逗玩窗口」开的 ?play=1。
    if (document.body.classList.contains("im")) {
      var entrySeq = newSeq(1050, false);
      setTimeout(function () {
        mascot.classList.add("show");
        if (alive(entrySeq)) setPose("sit", 0, entrySeq);
      }, 800);
    }

    // 深夜彩蛋：23:00–05:00 打开才说一句，且 6 小时内只打一次招呼。
    // 白天永远不触发 —— 不制造"她怎么老在说话"的噪音。
    try {
      var hr = new Date().getHours();
      var NIGHT_KEY = "omitone.pet.night";
      var lastNight = Number(localStorage.getItem(NIGHT_KEY) || 0);
      if ((hr >= 23 || hr < 5) && Date.now() - lastNight > 6 * 3600 * 1000) {
        setTimeout(function () {
          try {
            if (!mascot.classList.contains("show") || bookOpen || gameOpen || dragging || Date.now() < petBusyUntil) return;
            // 她正说着话就不插嘴：开屏那句「今天一起刷了 N 分钟」亮 3.2 秒，1.4 秒这拍硬挤会把日报顶掉。
            // 顶掉之前这一格是**先记下 6 小时标记再说**，所以那一晚的招呼也一并白扣了。
            if (bubble && bubble.classList.contains("show")) return;
            localStorage.setItem(NIGHT_KEY, String(Date.now()));
            setPose("sad", 2600);
            sayLine("nightWarn", null, 2800);
          } catch (e) {}
        }, 1400);
      }
    } catch (e) {}

    // ── 悬停工具条 / 双击收起 / 换装 ──────────────────────────────────────
    var OUT_KEY = "omitone.pet.outfit";
    var HIDE_KEY = "omitone.pet.hidden";
    // 三个立绘池（服装 / 表情 / 姿势）的真源在 `popup/pet-game.js` 的 `ART` ——
    // 上课页那位伴侣（content.js）随机换装也读同一份，抄两份必然漂移。
    // 池子的分类依据（"前缀不可信、只能按像素核实"）与机检都写在那里。
    var ART = self.OmitonePetGame.ART;
    var SKINS = ART.SKINS;
    var FACES = ART.FACES;
    var POSES = ART.POSES;
    // 动作库：不占素材，全是 CSS 形变（+ 一个头顶字符）。第三个值 = 停留时长。
    var ANIMS = [
      ["spin", "转圈", 950], ["jump", "蹦一下", 760], ["shake", "摇头", 1000],
      ["bow", "鞠个躬", 1000], ["peek", "探头", 1150], ["dizzy", "晕乎", 1400],
      ["sleep", "打盹", 2300], ["cheer", "欢呼", 1200], ["surprise", "吓一跳", 700],
      ["think", "思考", 2000], ["sing", "哼歌", 1900],
      ["nod", "点点头", 1100], ["sway", "晃一晃", 1200],
      ["stretch", "伸个懒腰", 1400], ["heart", "比个心", 900]
    ];
    var OUTFITS = SKINS.length;
    var immersive = document.body.classList.contains("im");
    var POS_KEY = immersive ? "omitone.pet.pos.im" : "omitone.pet.pos";
    // 底部那条控制带（返回设置 / 恢复角色入口）是 fixed 居中在 bottom:18px。
    // 沉浸式里把她拖到底不许压住它 —— 现场量到重叠 2x27，按钮被她盖住就点不着了。
    // 留白从**那条自己的盒子**量回来，不写死一个"差不多"的高度（换字号它就骗人）。
    function controlBand() {
      if (!immersive) return 24;
      var bar = document.querySelector(".im-controls");
      var b = bar && bar.getBoundingClientRect();
      if (!b || !b.height) return 24;
      return Math.round(window.innerHeight - b.top) + 8;
    }
    function clampPosition(x, y) {
      var w = mascot.offsetWidth || (immersive ? 150 : 40);
      var h = mascot.offsetHeight || (immersive ? 210 : 56);
      // 工具条向左伸出、位于人物底部，也必须留在视口里。
      var minX = immersive ? 2 : Math.max(2, 88 - w);
      var maxX = Math.max(minX, window.innerWidth - w - 12);
      var maxY = Math.max(2, window.innerHeight - h - controlBand());
      return { x: Math.round(Math.max(minX, Math.min(maxX, x))), y: Math.round(Math.max(2, Math.min(maxY, y))) };
    }
    function putPosition(x, y) {
      var p = clampPosition(x, y);
      mascot.style.translate = p.x + "px " + p.y + "px";
      return p;
    }
    function homePosition() {
      if (!immersive) return { x: window.innerWidth - 56, y: 2 };
      // 竖直方向在「控制条以上」那一段里居中，别拿整个视口当高度 ——
      // 矮窗口里 (innerHeight-210)/2 会把她的脚正好落在按钮条上。
      var loose = Math.max(2, Math.round((window.innerHeight - 210) / 2));
      return { x: (window.innerWidth - 150) / 2, y: clampPosition(0, loose).y };
    }
    var FACE_KEY = "omitone.pet.face";
    var faceIdx = -1;
    /** 换动作时的过渡：先缩一下、再弹回、带一点侧倾 —— 让"换图"看起来像"动了一下" */
    function playMotion(el) {
      if (isEcoMotion()) return;
      try {
        el.animate([
          { transform: "scale(1) rotate(0deg)" },
          { transform: "scale(.92) rotate(-4deg)", offset: .35 },
          { transform: "scale(1.06) rotate(3deg)", offset: .72 },
          { transform: "scale(1) rotate(0deg)" }
        ], { duration: 460, easing: "cubic-bezier(.34,1.5,.64,1)" });
      } catch (e) {}
    }
    var poseIdx = 0;
    // 上次把她拖到哪儿了？就放回哪儿
    try {
      var savedPos = localStorage.getItem(POS_KEY);
      var home = homePosition();
      var xy = savedPos ? savedPos.split(",") : [String(home.x), String(home.y)];
      var px = Number(xy[0]), py = Number(xy[1]);
      if (xy.length === 2 && Number.isFinite(px) && Number.isFinite(py)) putPosition(px, py);
      else putPosition(home.x, home.y);
    } catch (e) {}
    window.addEventListener("resize", function () {
      var r = mascot.getBoundingClientRect();
      putPosition(r.left, r.top);
    });
    var outfitIdx = 0;
    var LOCK_KEY = "omitone.pet.manualUntil";
    var outfitLockUntil = 0;
    try { outfitLockUntil = Number(localStorage.getItem(LOCK_KEY) || 0) || 0; } catch (e) {}
    function lockManualOutfit() {
      outfitLockUntil = Date.now() + 10 * 60 * 1000;
      try { localStorage.setItem(LOCK_KEY, String(outfitLockUntil)); } catch (e) {}
    }
    function applyOutfit(i) {
      outfitIdx = ((i % OUTFITS) + OUTFITS) % OUTFITS;
      if (outfitIdx) mascot.setAttribute("data-outfit", String(outfitIdx));
      else mascot.removeAttribute("data-outfit");
      // 真的换图 —— 之前只加了 hue-rotate，而情绪也会写 filter，两家抢同一个属性，
      // 谁后写谁生效 → 看着就是"点了没反应"。改用换 src，彻底不碰 filter。
      var art = mascot.querySelector(".pet-art");
      if (art) art.setAttribute("src", SKINS[outfitIdx] || SKINS[0]); playMotion(art);
      try {
        localStorage.setItem(OUT_KEY, String(outfitIdx));
        localStorage.setItem("omitone.pet.src", SKINS[outfitIdx] || SKINS[0]);
      } catch (e) {}
      return outfitIdx;
    }
    // 预载全部立绘，切换时不闪
    SKINS.forEach(function (f) { try { var im = new Image(); im.src = f; } catch (e) {} });

    // 立绘册里选的是**某一张图**，它不一定是"第几套衣服"。
    // 所以单独存一份 src，下次打开原样恢复 —— 否则选了表情、重开又变回服装。
    // ⚠️ 必须在 applyOutfit 之前读：它内部会把当前服装写进 SRC_KEY，
    //    读晚了拿到的是 pet.png，选过的样子等于白选。
    var SRC_KEY = "omitone.pet.src";
    var savedSrc = null;
    try { savedSrc = localStorage.getItem(SRC_KEY); } catch (e) {}

    try { outfitIdx = applyOutfit(Number(localStorage.getItem(OUT_KEY) || 0)); } catch (e) {}
    var allowedSources = SKINS.concat(FACES, POSES);
    if (savedSrc && allowedSources.indexOf(savedSrc) >= 0) {
      try {
        var art0 = mascot.querySelector(".pet-art");
        if (art0) art0.setAttribute("src", savedSrc);
        syncIndexFromSrc(savedSrc);
        localStorage.setItem(SRC_KEY, savedSrc);   // applyOutfit 刚刚覆盖过，写回来
      } catch (e) {}
    }

    // ── 立绘册 ──────────────────────────────────────────────────────────
    // 服装 48 / 表情 25 / 姿势 28（去重后 100 张）。按顺序点「装」找一套要按十几次，
    // 所以给一个能直接挑的网格；顺便当作已收集多少张的"图鉴"。
    var book = document.getElementById("petBook");
    var bookBody = document.getElementById("petBookBody");
    var bookMeta = document.getElementById("petBookMeta");
    var bookOpen = false;

    function markBook() {
      if (!bookBody) return;
      var a = mascot.querySelector(".pet-art");
      var cur = a ? a.getAttribute("src") : "";
      var cells = bookBody.querySelectorAll(".pet-book-cell");
      for (var i = 0; i < cells.length; i++) {
        cells[i].classList.toggle("on", cells[i].getAttribute("data-src") === cur);
      }
    }
    function buildBook() {
      if (!bookBody || bookBody.firstChild) return;
      var groups = [["服装", SKINS], ["表情", FACES], ["姿势（默认装束）", POSES]];
      var html = "", seen = {};
      groups.forEach(function (g) {
        // pet.png 既是"默认服装"也是"默认姿势"，同一张图只摆一次，免得张数对不上
        var list = g[1].filter(function (f) { if (seen[f]) return false; seen[f] = 1; return true; });
        if (!list.length) return;
        html += '<div class="pet-book-sep">' + g[0] + " · " + list.length + " 张</div>";
        list.forEach(function (f) {
          html += '<button type="button" class="pet-book-cell" data-src="' + f +
                  '" title="' + f.replace(/\.png$/, "") + '"><img src="' + f + '" alt="" draggable="false"></button>';
        });
      });
      // 动作组不是图，所以排一片文字按钮
      html += '<div class="pet-book-sep">动作 · ' + ANIMS.length + " 个</div>";
      ANIMS.forEach(function (a) {
        html += '<button type="button" class="pet-book-anim" data-anim="' + a[0] + '">' + a[1] + "</button>";
      });
      html += '<button type="button" class="pet-book-anim" data-anim="random">随机动作</button>';
      html += '<div id="petBookAch"></div>';   // 成就区块由 renderBookAch() 每次打开/解锁时刷新（进度是活的，不进静态 html）
      bookBody.innerHTML = html;
      if (bookMeta) {
        // pet.png 同时算服装和姿势，按去重后的张数报，别把同一张图标成两张
        var uniq = {};
        SKINS.concat(FACES, POSES).forEach(function (f) { uniq[f] = 1; });
        bookMeta.textContent = Object.keys(uniq).length + " 张立绘";
      }
    }
    /** 成就区块：每次打开面板/解锁成就都重算 —— 进度提示是活的 */
    function renderBookAch() {
      var game = getGame();
      if (!game || !bookBody || !bookBody.firstChild) return;
      var box = document.getElementById("petBookAch");
      if (!box || !bondState) return;
      var list = game.ACHIEVEMENTS || [];
      var on = 0, html = "";
      for (var i = 0; i < list.length; i++) {
        var a = list[i], got = !!(bondState.ach && bondState.ach[a.id]);
        if (got) on++;
        var hint = got ? "" : game.achHint(bondState, a);
        html += '<div class="pet-book-ach' + (got ? " on" : "") + '"><b>' + (got ? "✦ " : "") + a.name + "</b><span>" + a.desc + hint + "</span></div>";
      }
      box.innerHTML = '<div class="pet-book-sep">成就 · ' + on + " / " + list.length + "</div>" + html;
    }
    function openBook() {
      if (!book) return;
      closeGame();
      closeChat();
      closeDiag();
      setPose("sit");   // 打开面板也是明确的用户操作，旧彩蛋/闲置动作立即让位
      mascot._bookOpen = true;
      buildBook();
      renderBookAch();
      book.classList.add("show");
      book.setAttribute("aria-hidden", "false");
      bookOpen = true;
      markBook();
    }
    function closeBook() {
      if (!book || !bookOpen) return;
      book.classList.remove("show");
      book.setAttribute("aria-hidden", "true");
      bookOpen = false;
      mascot._bookOpen = false;
    }
    /** 选了某张图之后，把三个"顺序切换"的索引也拨到对应位置，
     *  否则下次按「装」会从旧索引继续，看起来像跳回去了。 */
    function syncIndexFromSrc(src) {
      var i;
      if ((i = SKINS.indexOf(src)) >= 0) { outfitIdx = i; try { localStorage.setItem(OUT_KEY, String(i)); } catch (e) {} }
      else if ((i = FACES.indexOf(src)) >= 0) { faceIdx = i; try { localStorage.setItem(FACE_KEY, String(i)); } catch (e) {} }
      else if ((i = POSES.indexOf(src)) >= 0) { poseIdx = i; }
    }

    // ── 记忆翻牌（点工具条的「玩」）────────────────────────────────────
    // 卡面就是她的表情图（FACES）；规则在 popup/pet-game.js：每天**首胜** +1
    // 好感，最佳纪录（步数少者优先，平了比秒数）是棘轮只往上记。这里只做
    // 发牌、翻面与配对，存档结算全走规则层 —— 与册子同款三样关法（×/点外面/Esc）。
    var gamePanel = document.getElementById("petGame");
    var gameBody = document.getElementById("petGameBody");
    var gameMeta = document.getElementById("petGameMeta");
    var gameOpen = false;
    var gameCards = [];
    var gameFirst = null;
    var gameBusy = false;
    var gameMoves = 0;
    var gameStartAt = 0;
    var gameTimer = null;
    // 本局已结算过 —— 每对配对各排一枚 320ms 回调，翻得快时它们**同帧醒来**，
    // 六枚都看到满盘就会连入账六次；再叠加 storage 回声把内存档拨回旧值，
    // 最终落在哪个中间值全看交错（e2e 实测读回 3）。一局只许入账一次。
    var gameSettled = false;

    function gameBestText() {
      if (!bondState || !bondState.memoryBestMoves) return "尚无纪录";
      return "最佳 " + bondState.memoryBestMoves + " 步 · " + (bondState.memoryBestSeconds || 0) + " 秒";
    }
    function stopGameTimer() {
      if (gameTimer) { clearInterval(gameTimer); gameTimer = null; }
    }
    function gameTick() {
      if (!gameMeta || !gameStartAt) return;
      gameMeta.textContent = "步数 " + gameMoves + " · " + Math.round((Date.now() - gameStartAt) / 1000) + " 秒 · " + gameBestText();
    }
    function buildGameBoard() {
      if (!gameBody) return;
      var g = getGame();
      var deck = g ? g.dealMemoryDeck() : [];
      var html = "";
      for (var i = 0; i < deck.length; i++) {
        html += '<button type="button" class="pet-card" data-face="' + deck[i] +
                '" title="？"><img src="' + deck[i] + '" alt="" draggable="false"></button>';
      }
      gameBody.innerHTML = html;
      gameCards = [];
      var els = gameBody.querySelectorAll(".pet-card");
      for (var j = 0; j < els.length; j++) {
        gameCards.push({ el: els[j], face: els[j].getAttribute("data-face"), done: false });
      }
    }
    /** 台词优先级与摸头/结时长同一族：升级 > 成就 > 玩赢了 —— 谁在说话，别互相顶 */
    function checkGameWin() {
      var doneCount = 0;
      for (var i = 0; i < gameCards.length; i++) if (gameCards[i].done) doneCount++;
      if (doneCount !== gameCards.length) return;
      if (gameSettled) return;
      gameSettled = true;
      stopGameTimer();
      var sec = gameStartAt ? Math.round((Date.now() - gameStartAt) / 1000) : 0;
      gameStartAt = 0;
      var g = getGame();
      if (!g || !bondState) {
        if (gameMeta) gameMeta.textContent = "完成 " + gameMoves + " 步 · " + sec + " 秒";
        return;
      }
      var result = g.recordMemoryWin(bondState, todayKey(), gameMoves, sec);
      bondState = result.state;
      persistBond();
      renderBond(bondState);
      syncStudyIntoGame();
      if (gameMeta) {
        gameMeta.textContent = result.firstToday
          ? "首胜 " + gameMoves + " 步 · " + sec + " 秒 · 好感 +" + result.gained
          : "完成 " + gameMoves + " 步 · " + sec + " 秒（今天的 +1 已领过）";
      }
      if (result.leveledUp) {
        celebrateBond(result.level);
      } else {
        var freshAch = checkAchievements();   // 只赢了没升级，也可能正好点亮成就
        if (freshAch) celebrateAchievement(freshAch);
        else {
          if (result.gained > 0 && mascot) {
            var rect = mascot.getBoundingClientRect();
            heartBurst(rect.left + rect.width / 2, rect.top + 8);
            setPose("happy", 1600);
          }
          sayAs("gamewin", petLine("gamewin"), 3000);
        }
      }
    }
    function onCardClick(ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest(".pet-card") : null;
      if (!b || gameBusy || !gameOpen) return;
      var card = null;
      for (var i = 0; i < gameCards.length; i++) if (gameCards[i].el === b) { card = gameCards[i]; break; }
      if (!card || card.done || card === gameFirst) return;
      b.classList.add("up");
      if (!gameStartAt) { gameStartAt = Date.now(); gameTimer = setInterval(gameTick, 1000); }
      if (!gameFirst) { gameFirst = card; return; }
      gameMoves++;
      var first = gameFirst;
      gameFirst = null;
      if (first.face === card.face) {
        first.done = card.done = true;
        setTimeout(function () {
          first.el.classList.remove("up"); first.el.classList.add("done");
          card.el.classList.remove("up"); card.el.classList.add("done");
          checkGameWin();
        }, 320);
      } else {
        gameBusy = true;
        setTimeout(function () {
          first.el.classList.remove("up");
          card.el.classList.remove("up");
          gameBusy = false;
        }, 700);
      }
      gameTick();
    }
    function openGame() {
      if (!gamePanel) return;
      closeBook();   // 两个面板都钉在屏幕中央，先收其余面板免得叠着
      closeChat();
      closeDiag();
      setPose("sit");
      gameMoves = 0;
      gameFirst = null;
      gameBusy = false;
      gameSettled = false;
      gameStartAt = 0;
      stopGameTimer();
      buildGameBoard();
      if (gameMeta) gameMeta.textContent = "每天首胜 +1 好感 · " + gameBestText();
      gamePanel.classList.add("show");
      gamePanel.setAttribute("aria-hidden", "false");
      gameOpen = true;
    }
    function closeGame() {
      if (!gamePanel || !gameOpen) return;
      gamePanel.classList.remove("show");
      gamePanel.setAttribute("aria-hidden", "true");
      gameOpen = false;
      stopGameTimer();
      gameFirst = null;
      gameBusy = false;
    }
    if (gamePanel) {
      if (gameBody) gameBody.addEventListener("click", onCardClick);
      var gameCloseBtn = document.getElementById("petGameClose");
      if (gameCloseBtn) gameCloseBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        closeGame();
      });
      // 点面板外面关掉。工具条上的「玩」要排除，否则会被判成"点外面"先关再开。
      document.addEventListener("mousedown", function (ev) {
        if (!gameOpen) return;
        if (gamePanel.contains(ev.target)) return;
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
        closeGame();
      });
      document.addEventListener("keydown", function (ev) {
        if (gameOpen && (ev.key === "Escape" || ev.keyCode === 27)) closeGame();
      });
    }

    // ── 和她聊天（点工具条的「聊」；默认关，开关在设置「吉祥物」组）────────────
    // 发请求统一走 popup.js 挂的 window.omitonePetChatSend（复用答题那条 api_fetch 链路，
    // 用户自己的 Key 按量计费）。这里只管界面：开关门、收发、渲染。历史只留内存
    // （弹窗一关就散），发给模型前由 popup.js 再截到最近 8 条。错误行**不进**历史 ——
    // 不是她说的话，别让下一轮以为她说过。渲染全走 textContent，用户打什么字都只是字。
    var chatPanel = document.getElementById("petChat");
    var chatLog = document.getElementById("petChatLog");
    var chatInput = document.getElementById("petChatInput");
    var chatSendBtn = document.getElementById("petChatSend");
    var chatOpen = false;
    var chatBusy = false;
    var chatHistory = [];

    function addChatRow(kind, text) {
      if (!chatLog) return;
      var row = document.createElement("div");
      row.className = "pet-chat-row " + kind;
      row.textContent = text;
      chatLog.appendChild(row);
      while (chatLog.children.length > 30) chatLog.removeChild(chatLog.firstChild);
      chatLog.scrollTop = chatLog.scrollHeight;
    }
    function openChat() {
      if (!chatPanel || chatOpen) return;
      closeBook();
      closeGame();
      closeDiag();
      setPose("sit");
      chatPanel.classList.add("show");
      chatPanel.setAttribute("aria-hidden", "false");
      chatOpen = true;
      if (chatInput) chatInput.focus();
    }
    function closeChat() {
      if (!chatPanel || !chatOpen) return;
      chatPanel.classList.remove("show");
      chatPanel.setAttribute("aria-hidden", "true");
      chatOpen = false;
      if (chatInput) chatInput.blur();
    }
    async function sendChat() {
      if (!chatOpen || chatBusy || !chatInput) return;
      var text = (chatInput.value || "").trim();
      if (!text) return;
      chatInput.value = "";
      chatHistory.push({ role: "user", text: text });
      addChatRow("user", text);
      chatBusy = true;
      if (chatSendBtn) { chatSendBtn.disabled = true; chatSendBtn.textContent = "…"; }
      var res = null;
      try {
        res = typeof window.omitonePetChatSend === "function"
          ? await window.omitonePetChatSend(chatHistory)
          : { ok: false, error: "界面没接上请求层" };
      } catch (eChat) {
        res = { ok: false, error: "" };
      }
      if (res && res.ok && res.text) {
        var reply = String(res.text).trim().slice(0, 160);
        chatHistory.push({ role: "assistant", text: reply });
        addChatRow("assistant", reply);
        setPose("happy", 1100);
      } else {
        var line = (res && res.noKey) ? "还没填 API Key 呢 —— 先去上面 API 设置配好再来找我聊呀"
          : (res && res.error ? "（" + String(res.error).slice(0, 80) + "）" : "（这会儿没联系上，等会儿再试？）");
        addChatRow("err", line);
      }
      chatBusy = false;
      if (chatSendBtn) { chatSendBtn.disabled = false; chatSendBtn.textContent = "发"; }
      if (chatInput) chatInput.focus();
    }
    if (chatPanel) {
      if (chatSendBtn) chatSendBtn.addEventListener("click", function (ev) { ev.stopPropagation(); sendChat(); });
      if (chatInput) chatInput.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { ev.preventDefault(); sendChat(); }
      });
      var chatCloseBtn = document.getElementById("petChatClose");
      if (chatCloseBtn) chatCloseBtn.addEventListener("click", function (ev) {
        ev.stopPropagation();
        closeChat();
      });
      // 与册子/翻牌同一族的三样关法：× / 点外面 / Esc。
      // 点外面要排除工具条 —— 否则点「聊」会被判成点外面，先关再开等于打不开。
      document.addEventListener("mousedown", function (ev) {
        if (!chatOpen) return;
        if (chatPanel.contains(ev.target)) return;
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
        closeChat();
      });
      document.addEventListener("keydown", function (ev) {
        if (chatOpen && (ev.key === "Escape" || ev.keyCode === 27)) closeChat();
      });
    }

    // ── 本地体检「诊」（批次 130）──────────────────────────────────────────
    // 判断层在 libs/diagnose.js（上课页她自己开口、这里、集成测试共用同一份规则）。
    // 这一层只做三件事：把日志交出去 → 把结论画出来（条数/长度已在判据层限死）→
    // 把「动手」转交给 popup.js 挂的那两枚现成按钮。**这里不点任何东西、不改任何配置。**
    //
    // 换装巧思（用户点单的原话：医生装→侦探装→修完换其他衣服）：
    //   诊断中 = ROLES.doctor（白大褂那张），点下修复按钮 = ROLES.detective（制服那张），
    //   两拍各 12 秒后自动换回她自己的衣服。
    // ⚠️ 换装**绝不写** OUT_KEY / SRC_KEY —— 那两格是用户自己挑的存档，
    //    为了一个彩蛋把人家的衣服改掉是 bug，不是巧思（同一族见「已完成任务重学」不许顺手覆盖配置）。
    var diagPanel = document.getElementById("petDiag");
    var diagLog = document.getElementById("petDiagLog");
    var diagMeta = document.getElementById("petDiagMeta");
    var diagAskBtn = document.getElementById("petDiagAsk");
    var diagCopyBtn = document.getElementById("petDiagCopy");
    var roleProp = document.getElementById("petRoleProp");
    var diagOpen = false;
    var diagBusy = false;
    var diagLast = null;          // 最近一次 analyze 的结果，「让她解释」拿它算摘要
    var diagExplain = "";         // 模型那句人话（重画时还要用，留在内存）
    var diagActNote = "";         // 刚做过那一发的回执（复检重画后也要还在卡片上）
    // 按钮字样只认这张表 —— 规则表里出现第三种 action 时，卡片宁可不给按钮，
    // 也不给一枚点了没反应的（沙盒局 B 实测：写死的二元三元式把未知型画成「去设置里补」）。
    var DIAG_ACTION_LABEL = { reload: "重载这一页", "open-settings": "去设置里补" };
    var roleTimer = 0;
    var roleSavedSrc = "";        // 穿上角色装之前那一张图，收工要换回它
    var ROLES = ART.ROLES || {};

    /** 穿上某个角色的衣服。**只改 <img src>**，12 秒后原样换回来。 */
    function dressRole(roleKey) {
      var role = ROLES[roleKey];
      var art = mascot.querySelector(".pet-art");
      if (!role || !art) return false;
      if (!roleTimer) roleSavedSrc = art.getAttribute("src") || "";
      art.setAttribute("src", role.file);
      playMotion(art);
      mascot.setAttribute("data-role", roleKey);
      if (roleProp) { roleProp.textContent = role.prop || ""; roleProp.classList.add("show"); }
      clearTimeout(roleTimer);
      roleTimer = setTimeout(function () { undressRole(); }, Number(role.ms) > 0 ? Number(role.ms) : 12000);
      return true;
    }
    function undressRole() {
      clearTimeout(roleTimer);
      roleTimer = 0;
      var art = mascot.querySelector(".pet-art");
      // 换回来时只认"进来时那一张"，中途用户自己换过衣服就不许覆盖他的选择
      if (art && roleSavedSrc && art.getAttribute("src") !== roleSavedSrc) art.setAttribute("src", roleSavedSrc);
      roleSavedSrc = "";
      mascot.removeAttribute("data-role");
      if (roleProp) roleProp.classList.remove("show");
    }

    function hhmmDiag(ms) {
      if (!(ms > 0)) return "";
      var d = new Date(ms);
      function p(n) { return (n < 10 ? "0" : "") + n; }
      return p(d.getHours()) + ":" + p(d.getMinutes());
    }

    function addDiagRow(cls) {
      var row = document.createElement("div");
      row.className = "pet-chat-row " + cls;
      diagLog.appendChild(row);
      // 有界的第二道把关：判据层最多交 4 条，这里再兜一次"整卡不超过 8 行"，
      // 免得将来谁把 MAX_FINDINGS 调大之后面板直接溢出。
      while (diagLog.children.length > 8) diagLog.removeChild(diagLog.firstChild);
      return row;
    }

    /** 把一次 analyze 的结果画进卡片（先清后画，全走 textContent —— 日志里出现什么字都只是字）。 */
    function renderDiag(res) {
      if (!diagLog) return;
      diagLog.textContent = "";
      var s = (res && res.stats) || {};
      var head = addDiagRow("pet-diag-sum");
      if (!res || res.verdict === "unknown") {
        head.classList.add("pet-diag-unknown");
        head.textContent = (res && res.note) || "日志读不出 —— 读不出不等于没问题，下面那句结论不能当真";
        return;
      }
      var seen = "看了 " + (s.inWindow || 0) + " 条（这 " + Math.max(1, Math.round((s.windowMs || 0) / 60000)) + " 分钟）";
      if (res.verdict === "healthy") {
        head.classList.add("pet-diag-note");
        // 「其中有过推进的记录」必须由 stats.progress 决定 —— 沙盒局 A 实测那一发：
        // stats.progress=false，卡片却照样印这句（AGENTS §2 #16：静音≠忘记，谎话比不说更糟）。
        head.textContent = "没发现要处理的事。" + seen +
          (s.progress ? "，其中有过推进的记录。" : "。这一窗里没看到推进的记录，只能说明没撞到异常。");
      } else if (res.verdict === "note") {
        head.textContent = "只是报个平安，没有要处理的。" + seen + "。";
      } else {
        head.textContent = seen + "，" + (res.findings || []).length + " 条要处理" +
          (res.totalRules > (res.findings || []).length ? "（还有 " + (res.totalRules - res.findings.length) + " 条没地方放）" : "") + "。";
      }
      (res.findings || []).forEach(function (f) {
        var row = addDiagRow("pet-diag-item sev" + (typeof f.severity === "number" ? f.severity : 1));
        var b = document.createElement("b");
        b.textContent = f.title + "（" + f.count + " 次" + (f.lastAt ? "，最后 " + hhmmDiag(f.lastAt) : "") + "）";
        row.appendChild(b);
        var why = document.createElement("span");
        why.className = "pet-diag-why";
        why.textContent = f.advice;
        row.appendChild(why);
        if (f.evidence) {
          var ev = document.createElement("span");
          ev.className = "pet-diag-ev";
          ev.textContent = f.evidence;
          row.appendChild(ev);
        }
        if (f.action) {
          var label = DIAG_ACTION_LABEL[f.action];
          if (label) {
            var btn = document.createElement("button");
            btn.type = "button";
            btn.setAttribute("data-diag-act", f.action);
            btn.textContent = label;
            row.appendChild(btn);
          }
        }
      });
      // 窗口之外的旧账（批次 375 / 沙盒局 A：30 分钟说没事，拉到 60 分钟点名 displaced:3）
      // 判据层已经砍到 ≤3 族、标题也带长度上限，这里只负责印出来，明确标「更早」。
      var hist = res.history || [];
      if (hist.length) {
        var hr = addDiagRow("pet-diag-item pet-diag-hist");
        hr.textContent = "更早还见过：" + hist.map(function (x) {
          return x.title + " " + x.count + " 次" + (x.lastAt ? "（最后 " + hhmmDiag(x.lastAt) + "）" : "");
        }).join("、") + " —— 不是这一轮的事";
      }
      if (diagExplain) {
        var ex = addDiagRow("pet-diag-item pet-diag-say");
        ex.textContent = diagExplain;
      }
      if (diagActNote) {
        var done = addDiagRow("pet-diag-item pet-diag-done sev0");
        done.textContent = diagActNote;
      }
    }

    /** 翻一遍日志环并画卡。`isRecheck` 只由「做完动作那一发」传 true：
     *  那一轮要保留回执、且抬头要说「复检后」还剩几条，不能装作是一次全新的体检。 */
    async function runDiag(isRecheck) {
      if (!diagPanel || !diagLog || diagBusy) return;
      diagBusy = true;
      if (diagMeta) diagMeta.textContent = "医生正在翻日志…";
      // 第一拍换医生装（诊断中）；换装失败（素材没入池）也不影响结论
      dressRole("doctor");
      var logs = [];
      try {
        logs = typeof window.omitonePetDiagReadLogs === "function" ? await window.omitonePetDiagReadLogs() : [];
      } catch (eDiag) {
        logs = [];
      }
      if (logs && logs.error) logs = [];
      var lib = (typeof self !== "undefined" && self.OmitoneDiagnose) || null;
      diagLast = lib && typeof lib.analyze === "function"
        ? lib.analyze(logs, { now: Date.now() })
        : { verdict: "unknown", findings: [], stats: {}, note: "体检规则没加载上（libs/diagnose.js 缺失）" };
      diagExplain = "";
      if (!isRecheck) diagActNote = "";   // 手动「再查一次」= 新的一轮，上一发的回执不占行
      renderDiag(diagLast);
      if (diagMeta) {
        var n = (diagLast.findings || []).length;
        diagMeta.textContent = diagLast.verdict === "unknown" ? "读不出 · 不联网"
          : isRecheck
            ? (diagLast.verdict === "issue" ? "复检后还剩 " + n + " 条 · 只读本地" : "复检后没发现了 · 只读本地")
            : (diagLast.verdict === "issue" ? "有 " + n + " 条 · 只读本地" : "只读本地 · 不花钱");
      }
      diagBusy = false;
    }

    function openDiag() {
      if (!diagPanel || diagOpen) return;
      closeBook();
      closeGame();
      closeChat();
      setPose("sit");
      diagPanel.classList.add("show");
      diagPanel.setAttribute("aria-hidden", "false");
      diagOpen = true;
      runDiag();
    }
    function closeDiag() {
      if (!diagPanel || !diagOpen) return;
      diagPanel.classList.remove("show");
      diagPanel.setAttribute("aria-hidden", "true");
      diagOpen = false;
      undressRole();      // 关上卡片 = 这一轮结束，不许把医生装留在身上
    }

    /** 这轮诊断的**唯一**摘要算法：「让她解释」与「复制诊断」都从这里取，⛔ 各拼一份第二基准
     *  （AGENTS §2 #18/#23：同一件事两份写法早晚会漂 —— 漂了以后用户贴出来的和模型听到的不是同一段）。
     *  算不出来交空串，由调用方单独说「这一格读不出」，⛔ 塌进「没有诊断」（§2 #12）。 */
    function diagDigest() {
      if (!diagLast) return "";
      try {
        return (self.OmitoneDiagnose && self.OmitoneDiagnose.buildDigest)
          ? String(self.OmitoneDiagnose.buildDigest(diagLast) || "") : "";
      } catch (eD) { return ""; }
    }

    if (diagPanel) {
      var diagCloseBtn = document.getElementById("petDiagClose");
      if (diagCloseBtn) diagCloseBtn.addEventListener("click", function (ev) { ev.stopPropagation(); closeDiag(); });
      var diagRerunBtn = document.getElementById("petDiagRerun");
      if (diagRerunBtn) diagRerunBtn.addEventListener("click", function (ev) { ev.stopPropagation(); runDiag(); });
      // 「让她解释」：把**有界摘要**（≤900 字，判据层算好的那一份）走 #161 那条链路问一句人话。
      if (diagAskBtn) diagAskBtn.addEventListener("click", async function (ev) {
        ev.stopPropagation();
        if (!diagLast || diagExplain || diagAskBtn.disabled) return;
        if (diagLast.verdict === "unknown") { diagExplain = "读不出来的东西没法解释 —— 先按 F5 让页面把日志重新写起来。"; renderDiag(diagLast); return; }
        var digest = diagDigest();
        if (!digest) { diagExplain = "摘要算不出来，这一条只能照上面的话手动做。"; renderDiag(diagLast); return; }
        diagAskBtn.disabled = true;
        diagAskBtn.textContent = "…";
        var res = null;
        try {
          res = typeof window.omitonePetDiagExplain === "function" ? await window.omitonePetDiagExplain(digest) : null;
        } catch (eAsk) { res = null; }
        diagAskBtn.disabled = false;
        diagAskBtn.textContent = "让她解释";
        diagExplain = res && res.ok ? String(res.text)
          : (res && res.noKey ? "没填 API Key，这一句问不到模型 —— 上面的建议照做就行。"
            : (res && res.error ? "问模型没成（" + String(res.error).slice(0, 60) + "），上面的建议照做就行。"
              : "问模型没成，上面的建议照做就行。"));
        if (diagOpen) renderDiag(diagLast);
      });
      // 「复制诊断」（批次 515 / 队列 #326）：用户要发给别人的就是**上面那一段**，所以取同一份摘要。
      // 四格各占一格：还没查过 / 摘要算不出来 / 真写成 / 写不成（§2 #12）—— ⛔ 静默，也 ⛔ 没写成还说「已复制」。
      var diagCopying = false;
      if (diagCopyBtn) diagCopyBtn.addEventListener("click", async function (ev) {
        ev.stopPropagation();
        if (diagCopying || diagCopyBtn.disabled) return;
        if (!diagLast) {
          // 这一格的话只能写进**永远在的那行抬头**：`diagActNote` 那一行只由 `renderDiag` 印，而空结果那一发
          // 在开头 `!res` 处印完「日志读不出」就 return —— 写进去既落不到卡上，又会在下一次重画时顶着
          // 「刚做过那一发」的身份冒出来（AGENTS §2 #14／#16：静音与停在「决定不做」都不算诚实）。
          if (diagMeta) diagMeta.textContent = "还没查过 · 先按「再查一次」";
          return;
        }
        var digest2 = diagDigest();
        if (!digest2) {
          diagActNote = "摘要算不出来 —— 长按选中上面那几行也能带走。";
          if (diagMeta) diagMeta.textContent = "没动手 · 只读本地";
          if (diagOpen) renderDiag(diagLast);
          return;
        }
        diagCopying = true;
        var prevCopy = diagCopyBtn.textContent;
        diagCopyBtn.disabled = true;
        diagCopyBtn.textContent = "…";
        var rCopy = null;
        try {
          rCopy = typeof window.omitonePetDiagCopy === "function" ? await window.omitonePetDiagCopy(digest2) : null;
        } catch (eCopy) { rCopy = null; }
        diagCopyBtn.disabled = false;
        diagCopyBtn.textContent = prevCopy;
        diagCopying = false;
        diagActNote = (rCopy && rCopy.note) ? String(rCopy.note).slice(0, 80)
          : "复制这一发没接上界面 —— 长按选中上面那几行吧";
        if (diagMeta) diagMeta.textContent = rCopy && rCopy.ok ? "已复制 · 只读本地" : "没复制上 · 只读本地";
        if (diagOpen) renderDiag(diagLast);
      });
      // 修复按钮：转交 popup.js 那两个现成动作，第二拍换侦探装（"她正在查/正在动手"）。
      diagLog && diagLog.addEventListener("click", async function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest("button[data-diag-act]") : null;
        if (!b) return;
        ev.stopPropagation();
        var kind = b.getAttribute("data-diag-act");
        if (b.disabled) return;
        b.disabled = true;
        var prev = b.textContent;
        b.textContent = "…";
        dressRole("detective");
        var r = null;
        try {
          r = typeof window.omitonePetDiagAction === "function" ? await window.omitonePetDiagAction(kind) : null;
        } catch (eAct) { r = null; }
        b.disabled = false;
        b.textContent = prev;
        diagActNote = (r && r.note) ? String(r.note).slice(0, 80) : "这个动作没接上界面，照上面的话手动做吧";
        if (diagMeta) diagMeta.textContent = r && r.ok ? "动作已交出去 · 只读本地" : "动作没做成 · 只读本地";
        renderDiag(diagLast);
        // 做完要自己再量一次（沙盒局 B 实测：重新读日志次数=0，全靠用户手动「再查一次」）。
        // 留 1.5 秒是让那一页把新日志写进环，别拿动作前的旧环复检。
        if (r && r.ok && diagOpen) {
          window.setTimeout(function () { if (diagOpen && !diagBusy) runDiag(true); }, 1500);
        }
      });
      // 与聊天/册子同一族的三样关法：× / 点外面 / Esc（点外面排除工具条，否则点「诊」打不开）
      document.addEventListener("mousedown", function (ev) {
        if (!diagOpen) return;
        if (diagPanel.contains(ev.target)) return;
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
        closeDiag();
      });
      document.addEventListener("keydown", function (ev) {
        if (diagOpen && (ev.key === "Escape" || ev.keyCode === 27)) closeDiag();
      });
    }

    // 上次按了"藏"就一直藏着，直到在窗口底部点「让她回来」。
    // ⚠️ 必须带 important：`body.im > #mascot{display:block!important}` 是那把"只露她"的
    //   白名单尺，普通内联样式赢不过它 —— 不带 important 的"藏"在现场等于没按。
    try {
      if (localStorage.getItem(HIDE_KEY) === "1") mascot.style.setProperty("display", "none", "important");
    } catch (e) {}

    var tools = document.getElementById("petTools");
    if (tools) {
      tools.addEventListener("click", function (ev) {
        var b = ev.target && ev.target.closest ? ev.target.closest("button[data-act]") : null;
        if (!b) return;
        ev.stopPropagation();
        ev.stopImmediatePropagation && ev.stopImmediatePropagation();
        var act = b.getAttribute("data-act");
        // 她身上只剩「玩」「藏」两枚（1.3.1 起）：换装/表情/姿势走随机与立绘册，
        // 聊天/体检挪到窗口底部那排带汉字的大按钮，入口在 .im-controls。
        if (act === "game") {
          if (gameOpen) closeGame(); else openGame();
        } else if (act === "hide") {
          newSeq(0, true);
          closeBook();
          closeGame();
          closeChat();
          closeDiag();
          try { localStorage.setItem(HIDE_KEY, "1"); } catch (e) {}
          mascot.style.setProperty("display", "none", "important");
        }
      });
    }

    // 逗玩窗口底部那排汉字按钮：与工具条同一批开合函数，只是入口更大、字读得清。
    var imBookBtn = document.getElementById("imBook");
    if (imBookBtn) imBookBtn.addEventListener("click", function () {
      if (bookOpen) closeBook(); else openBook();
    });
    var imChatBtn = document.getElementById("imChat");
    if (imChatBtn) imChatBtn.addEventListener("click", function () {
      // 「和她聊天」只在开关打开时认（按钮本身也是开关开着才显示，这里是对形状的第二次把关）
      if (!document.body.classList.contains("pet-chat-on")) return;
      if (chatOpen) closeChat(); else openChat();
    });
    var imDiagBtn = document.getElementById("imDiag");
    if (imDiagBtn) imDiagBtn.addEventListener("click", function () {
      if (chatOpen) closeChat();
      if (diagOpen) closeDiag(); else openDiag();
    });

    // 设置页「吉祥物」栏的三个入口经 popup.js 开窗带上 &open=，进来直接落到对应面板。
    try {
      var openTo = new URLSearchParams(location.search).get("open");
      if (document.body.classList.contains("im") && openTo) {
        if (openTo === "book") openBook();
        else if (openTo === "chat" && document.body.classList.contains("pet-chat-on")) openChat();
        else if (openTo === "diag") openDiag();
      }
    } catch (e) {}

    // 双击：收成小头像 / 展开
    if (mascot) {
      mascot.addEventListener("dblclick", function (ev) {
        if (ev.target && ev.target.closest && ev.target.closest("button")) return;
        ev.stopPropagation();
        ev.preventDefault();
        mascot.classList.toggle("collapsed");
      });
    }

    var lastRandomAnim = -1;
    function randomAnim() {
      var i = Math.floor(Math.random() * (lastRandomAnim < 0 ? ANIMS.length : ANIMS.length - 1));
      if (lastRandomAnim >= 0 && i >= lastRandomAnim) i += 1;
      lastRandomAnim = i;
      return ANIMS[i];
    }

    // ── 立绘册：点图直接换，点外面 / 按 Esc / 点 × 关上 ────────────────
    if (book) {
      book.addEventListener("click", function (ev) {
        var animBtn = ev.target && ev.target.closest ? ev.target.closest(".pet-book-anim") : null;
        if (animBtn) {
          ev.stopPropagation();
          var key = animBtn.getAttribute("data-anim");
          if (key === "random") key = randomAnim()[0];
          for (var i = 0; i < ANIMS.length; i++) {
            if (ANIMS[i][0] === key) {
              var animSeq = newSeq(ANIMS[i][2] + 250, true);
              setPose(ANIMS[i][0], ANIMS[i][2], animSeq);
              break;
            }
          }
          return;
        }
        var cell = ev.target && ev.target.closest ? ev.target.closest(".pet-book-cell") : null;
        if (!cell) return;
        ev.stopPropagation();
        setPose("happy", 700);
        var src = cell.getAttribute("data-src");
        var art = mascot.querySelector(".pet-art");
        if (art) { art.setAttribute("src", src); playMotion(art); }
        syncIndexFromSrc(src);
        try { localStorage.setItem(SRC_KEY, src); } catch (e) {}
        lockManualOutfit();   // 挑好的样子别被闲置轮换改掉，跨重开仍有效
        markBook();
        addMood(1);
      });
      var bookClose = document.getElementById("petBookClose");
      if (bookClose) {
        bookClose.addEventListener("click", function (ev) {
          ev.stopPropagation();
          closeBook();
        });
      }
      // 点面板外面关掉。工具条上的「册」要排除，否则会被判成"点外面"先关再开。
      document.addEventListener("mousedown", function (ev) {
        if (!bookOpen) return;
        if (book.contains(ev.target)) return;
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
        closeBook();
      });
      document.addEventListener("keydown", function (ev) {
        if (bookOpen && (ev.key === "Escape" || ev.keyCode === 27)) closeBook();
      });
    }

    // 右键角色 = 打开立绘册（不占工具条位置，也不用记按钮在哪）
    mascot.addEventListener("contextmenu", function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
      ev.preventDefault();
      openBook();
    });

    var stopped = false, idleLoopTimer = null, chatLoopTimer = null;
    function autonomousVisible() { return !stopped && !document.hidden && mascot.style.display !== "none"; }
    function stopAutonomous() {
      clearTimeout(idleLoopTimer); idleLoopTimer = null;
      clearTimeout(chatLoopTimer); chatLoopTimer = null;
      clearTimeout(moodPendingTimer); moodPendingTimer = null;
      clearTimeout(sayTimer); sayTimer = null;
      if (bubble) bubble.classList.remove("show");
      mascot.classList.add("is-paused");
    }
    function resumeAutonomous() {
      if (!autonomousVisible()) return;
      mascot.classList.remove("is-paused");
      idleLoop(); chatLoop();
      flushMood();
    }
    document.addEventListener("visibilitychange", function () {
      if (!autonomousVisible()) stopAutonomous(); else resumeAutonomous();
    });
    var hideObserver = new MutationObserver(function () {
      if (!autonomousVisible()) stopAutonomous(); else resumeAutonomous();
    });
    hideObserver.observe(mascot, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("pagehide", function () {
      stopped = true;
      newSeq(0, true);
      stopAutonomous();
      clearTimeout(poseTimer);
      motionObserver.disconnect(); hideObserver.disconnect();
      timeoutHandles.forEach(function (id) { window.clearTimeout(id); }); timeoutHandles.clear();
      intervalHandles.forEach(function (id) { window.clearInterval(id); }); intervalHandles.clear();
    });

    // ── 闲置自动轮换：没人理她时，自己换姿态、偶尔换身衣服 ──────────────
    // 12~25 秒一次，运行中（data-busy）不打扰。
    // 姿态**跟着心情走**：高兴就多蹦、低落就多蔫 —— 这是"情绪驱动立绘"的第一步。
    function idleLoop() {
      if (idleLoopTimer || !autonomousVisible()) return;
      var wait = 12000 + Math.random() * 13000;
      idleLoopTimer = setTimeout(function () {
        idleLoopTimer = null;
        if (!autonomousVisible()) return;
        try {
          var hidden = !mascot || mascot.style.display === "none" || !mascot.classList.contains("show");
          // 有序列在演（彩蛋爬行等）就让位，别去抢姿势
          if (!hidden && !bookOpen && !dragging && !mascot.getAttribute("data-busy") && Date.now() > petBusyUntil) {
            if (Math.random() < 0.45 && Date.now() > outfitLockUntil) applyOutfit(Math.floor(Math.random() * OUTFITS));
            if (Math.random() < 0.2) {
              var a = ANIMS[Math.floor(Math.random() * ANIMS.length)];
              setPose(a[0], a[2]);
            } else {
              var band = moodBand(getMood());
              var poses = band === "high" ? ["happy", "happy", "point"]
                        : band === "low" ? ["sad", "sit", "sad"]
                        : ["sit", "happy", "point"];
              setPose(poses[Math.floor(Math.random() * poses.length)], 2800);
            }
            if (bookOpen) markBook();
          }
        } catch (e) {}
        idleLoop();
      }, wait);
    }
    idleLoop();

    // 「让她回来」：把她从「藏」里放回原位（入口在逗玩窗口底部那一排）。
    var imRestore = document.getElementById("imRestorePet");
    if (imRestore) imRestore.addEventListener("click", function () {
      newSeq(0, true);
      mascot.classList.remove("collapsed");
      mascot.style.removeProperty("display"); // 交还给 CSS（body.im > #mascot 的 block）接管
      mascot.classList.add("show");
      var home = homePosition(); putPosition(home.x, home.y);
      try { localStorage.removeItem(HIDE_KEY); localStorage.removeItem(POS_KEY); } catch (e) {}
      resumeAutonomous();
    });



    // ── 会说话：连戳躲避 / 自己嘟囔 / 按季节打招呼 ─────────────────────
    // ⚠️ 台词**一份真源都不许留在这里**（批次 64）：原先这一格有 SEASON_LINES、POKES 两份池子，
    //   POKES 还在本文件里出现了两次，上课页（content.js）另有 IDLE_LINES ——
    //   弹窗里听过的话页面上听不到、反过来也一样，用户读到的就是"翻来覆去那几句"。
    //   现在全部走 `petLine(名字)` → `popup/pet-game.js` 的 SAY 表。
    var sayTimer = null;
    function say(text, ms) {
      if (!bubble || document.hidden || mascot.style.display === "none" || stopped) return false;
      bubble.textContent = text;
      bubble.classList.add("show");
      clearTimeout(sayTimer);
      sayTimer = setTimeout(function () { bubble.classList.remove("show"); }, ms || 2600);
      return true;
    }
    /** 从规则层抽一句她该说的话。同一格连着两句不许一模一样（池子里 3~5 句时必然撞带）。
     *  @returns {string} 空串 = 那一格是空的／规则层没加载 —— 调用方据此**什么都不说** */
    var petLastSaid = {};
    function petLine(name, ctx) {
      var g = getGame();
      if (!g || typeof g.pickLine !== "function") return "";
      var line = String(g.pickLine(name, ctx || {}, null, petLastSaid[name]) || "");
      if (line) petLastSaid[name] = line;
      return line;
    }
    function sayAs(name, line, ms) {
      if (!line) return "";
      // 归因格（批次 61 的规矩）：**气泡真的亮了才写** —— 写在 say 之前等于"她没说话却登记成说过"，
      // 那种归因比没有归因更坏（测试会拿它当证据）。测试据此点名"这句是哪一族"，
      // 而不是钉某一句字面：钉字面就等于把台词池抄第二份。
      if (!say(line, ms)) return "";
      if (mascot) { mascot.dataset.sayFrom = name; mascot.dataset.sayLine = line; }
      return line;
    }
    function sayLine(name, ctx, ms) { return sayAs(name, petLine(name, ctx), ms); }

    // 连戳三次（2 秒内）→ 躲到旁边，并说一句；普通一下 = 摸头
    var pokeStamps = [], lastPat = 0, patCount = 0;
    if (mascot) {
      mascot.addEventListener("click", function (ev) {
        // 工具条上的操作不算"戳她"：任何祖先里带 pet-tools 的直接忽略
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) { ev.stopPropagation(); return; }
        if (suppressClick) { suppressClick = false; ev.preventDefault(); ev.stopPropagation(); return; }
        var now = Date.now();
        pokeStamps.push(now);
        pokeStamps = pokeStamps.filter(function (t) { return now - t < 2000; });
        if (pokeStamps.length >= 3) {
          pokeStamps = [];
          // 躲一下：在**当前位置**上挪开 16px，0.9 秒后回来。
          // 以前这里写的是 translate=""，等于把人瞬移到左上角 —— 拖过之后特别明显。
          var dodgeSeq = setPose("shake", 1200);       // 正在爬的话就地取消
          var rc0 = mascot.getBoundingClientRect();
          var bx = Math.round(rc0.left), by = Math.round(rc0.top);
          mascot.classList.remove("dodge");
          if (!isEcoMotion()) {
            var dodgeHome = mascot.style.translate;
            mascot.style.transition = "translate .28s cubic-bezier(.34,1.4,.64,1)";
            mascot.style.translate = Math.max(2, bx - 16) + "px " + by + "px";
            setTimeout(function () {
              if (!alive(dodgeSeq)) return;
              mascot.style.translate = dodgeHome;
              setTimeout(function () { if (alive(dodgeSeq)) mascot.style.transition = ""; }, 320);
            }, 900);
          }
          sayLine("dodge", null, 2200);
          addMood(-2);
        } else {
          // 摸头：冒心心 + 开心一下。心情 +1 有 4 秒冷却，免得连点直接刷满
          var rr = mascot.getBoundingClientRect();
          heartBurst(ev.clientX || (rr.left + rr.width / 2), ev.clientY || (rr.top + 8));
          setPose("happy", 800);
          if (now - lastPat > 4000) { lastPat = now; addMood(1); }
          // 好感度入账（每日有上限，规则在 pet-game.js）：出台词 / 升级庆祝。
          // 游戏层的任何失败都吞掉 —— 摸头本身的演出不能因为它坏掉
          // ⚠️ **一次摸头只出一句**，四支按优先级排：升级 > 点亮成就 > 每三下换一句口吻 > 本级摸头话。
          //   以前"每三下一句 poke"是**叠**在后面说的，于是第 3 下刚说完本级那句就被顶掉，
          //   跨级那一下更是把庆祝那句当场盖成「又戳我？」—— 用户永远只看得见最后一句，
          //   而归因格登记的也是它（批次 65 的 ⑦ 实测读出 from=poke）。
          patCount += 1;
          try {
            var patResult = petGamePat();
            if (patResult && patResult.leveledUp) celebrateBond(patResult.level);          // 升级台词压过一切
            else if (patResult && patResult.achievement) celebrateAchievement(patResult.achievement);
            else if (patCount % 3 === 0) sayLine("poke", null, 2000);
            else if (patResult && patResult.line) sayAs("pat", patResult.line, 2400);
          } catch (eGame) {}
        }
      });
    }

    // 自己嘟囔：45~90 秒一次，正在忙（运行中）就不打扰
    function chatLoop() {
      if (chatLoopTimer || !autonomousVisible()) return;
      var wait = 45000 + Math.random() * 45000;
      chatLoopTimer = setTimeout(function () {
        chatLoopTimer = null;
        if (!autonomousVisible()) return;
        try {
          if (mascot && mascot.style.display !== "none" && !mascot.getAttribute("data-busy")) {
            sayLine("season", { bucket: season }, 3000);
          }
        } catch (e) {}
        chatLoop();
      }, wait);
    }
    chatLoop();



    // ── 情绪 / 拖拽 / 运行状态联动 ──────────────────────────────────────
    //
    // 三条都是**只读或纯本地**的：
    //   · 情绪存在 localStorage，不参与任何答题/调度逻辑；
    //   · 拖拽只改自己的 translate；
    //   · 运行状态是"单向只读"——角色接收 `omitone:run` 事件，绝不反向影响运行。
    // 任何一步出错都被外层 try/catch 吞掉，不会波及刷课。
    var MOOD_KEY = "omitone.pet.mood";
    function getMood() { try { return Number(localStorage.getItem(MOOD_KEY) || 50); } catch (e) { return 50; } }
    /** 三个档位。用档位而不是具体数值，是为了让"变脸"只在跨档时发生一次 */
    function moodBand(m) { return m >= 80 ? "high" : (m <= 15 ? "low" : "mid"); }
    var moodWas = "", moodPendingTimer = null, pendingMoodBand = "";
    function flushMood() { if (pendingMoodBand) moodReact(pendingMoodBand); }
    /** 跨档演出：忙时延后到当前动作结束，不抢动作，也不永久吞掉反馈。 */
    function moodReact(band) {
      try {
        clearTimeout(moodPendingTimer);
        if (!autonomousVisible() || bookOpen || dragging) { pendingMoodBand = band; return; }
        if (Date.now() < petBusyUntil) {
          pendingMoodBand = band;
          moodPendingTimer = setTimeout(function () {
            moodPendingTimer = null;
            if (moodBand(getMood()) === band) moodReact(band);
          }, petBusyUntil - Date.now() + 1);
          return;
        }
        pendingMoodBand = "";
        if (band === "high") { setPose("cheer", 1200); sayLine("moodHigh", null, 2400); }
        else if (band === "low") { setPose("sad", 4200); sayLine("moodLow", null, 3000); }
        else { setPose("sit"); }
      } catch (e) {}
    }
    function applyMood(v) {
      if (!mascot) return;
      var m = Math.max(0, Math.min(100, v));
      try { localStorage.setItem(MOOD_KEY, String(m)); } catch (e) {}
      if (m >= 80) mascot.setAttribute("data-mood", "high");
      else if (m <= 15) mascot.setAttribute("data-mood", "low");
      else mascot.removeAttribute("data-mood");
      // 情绪条：宽度直接等于心情值，是后面"解锁成长"唯一要读的数字
      var bar = document.getElementById("petMood");
      if (bar) {
        if (bar.firstElementChild) bar.firstElementChild.style.width = m + "%";
        bar.setAttribute("title", "心情 " + Math.round(m) + " / 100");
      }
      // 只有**跨档**才演出；首次（moodWas 为空）只记档位 —— 刚打开不该被搭话
      var band = moodBand(m);
      if (band !== moodWas) {
        var had = moodWas;
        moodWas = band;
        if (had) moodReact(band);
      }
    }
    applyMood(getMood());

    function addMood(d) {
      var m = Math.max(0, Math.min(100, getMood() + d));
      applyMood(m);
      return m;
    }

    // ── 成长小游戏（好感度 / 等级 / 刷课时长）────────────────────────────
    // 存档真源是 chrome.storage.local 的 omitonePetBond —— **上课页的角色伴侣**
    // （content.js 注入）与弹窗共用同一份好感：在哪摸头都一样涨。
    // 旧版把存档放在弹窗自己的 localStorage 里，首次加载时自动迁移一次。
    // 规则在 popup/pet-game.js（纯函数、可测试）；这里只做存取与表现 ——
    // 与情绪同样的三条纪律：不读配置、不碰调度、出错只表现为"她没反应"。
    var BOND_KEY = "omitonePetBond";                 // 共享存档（chrome.storage）
    var LEGACY_BOND_KEY = "omitone.pet.bond";        // 旧版存档（弹窗 localStorage，只迁不走）
    var STUDY_STATS_KEY = "omitoneStudyStats";
    var bondState = null;
    function getGame() { return self.OmitonePetGame || null; }
    function todayKey() { var g = getGame(); return g ? g.dayKeyOf(Date.now()) : ""; }
    function persistBond() {
      try {
        var patch = {};
        patch[BOND_KEY] = bondState;
        chrome.storage.local.set(patch, function () { void chrome.runtime.lastError; });
      } catch (e) {}
    }
    function renderBond(state) {
      try {
        var game = getGame();
        if (!game || !state) return;
        var bar = document.getElementById("petBond");
        var badge = document.getElementById("petLevel");
        var lv = game.displayLevelOf(state);   // 只升不降：她不会因版本改动从"很熟"退回"生疏"
        var levelDef = game.LEVELS[lv] || game.LEVELS[0];
        var nextDef = game.LEVELS[lv + 1];
        // 进度条指向**下一级**：本级门槛到下一级门槛之间的位置
        var pct = nextDef
          ? Math.round((state.affection - levelDef.min) / Math.max(1, nextDef.min - levelDef.min) * 100)
          : 100;
        pct = Math.max(0, Math.min(100, pct));
        if (bar) {
          if (bar.firstElementChild) bar.firstElementChild.style.width = pct + "%";
          bar.setAttribute("title", "好感度 " + state.affection + " / " + game.RULES.max + " · " + levelDef.name +
            (nextDef ? "（下一级「" + nextDef.name + "」还差 " + (nextDef.min - state.affection) + " 点）" : "（已满）"));
        }
        if (badge) badge.textContent = levelDef.name;
        // 设置页「吉祥物」栏的状态行：设置页不画她了，这里只报等级与好感（跟着存档走）。
        var st = document.getElementById("petStatus");
        if (st) st.textContent = "现在「" + levelDef.name + "」· 好感 " + state.affection + " / " + game.RULES.max;
      } catch (e) {}
    }
    /** 成就解锁演出：比升级庆祝轻 —— 心心 + 一句话（升级台词优先，见调用处的 else if） */
    function celebrateAchievement(a) {
      try {
        if (!mascot || !a) return;
        var rect = mascot.getBoundingClientRect();
        heartBurst(rect.left + rect.width / 2, rect.top + 8);
        setPose("happy", 1400);
        sayLine('achievement', { name: a.name, line: a.line }, 3600);
      } catch (e) {}
    }
    /** 摸头/结刷课时长之后各跑一次：把新达标的成就写入存档并回报第一条 */
    function checkAchievements() {
      var game = getGame();
      if (!game || !bondState) return null;
      var fresh = game.evaluateAchievements(bondState, todayKey());
      if (!fresh.length) return null;
      var ids = [];
      for (var i = 0; i < fresh.length; i++) ids.push(fresh[i].id);
      game.markAchievements(bondState, ids, todayKey());
      persistBond();
      renderBond(bondState);
      renderBookAch();
      return fresh[0];
    }
    function petGamePat() {
      var game = getGame();
      if (!game || !bondState) return null;
      var result = game.onPat(bondState, todayKey(), Date.now(), petLastSaid.pat);
      bondState = result.state;
      if (result.line) petLastSaid.pat = result.line;   // 连戳时别两句一模一样
      persistBond();
      renderBond(bondState);
      syncStudyIntoGame();   // 摸头时顺手把攒下的刷课时长结一次（多数时候是空操作）
      if (!result.leveledUp) result.achievement = checkAchievements();
      return result;
    }
    function celebrateBond(level) {
      try {
        var game = getGame();
        if (!game || !mascot) return;
        var rect = mascot.getBoundingClientRect();
        heartBurst(rect.left + rect.width / 2, rect.top + 8);
        heartBurst(rect.left + rect.width / 3, rect.top + 20);
        setPose("cheer", 1600);
        var def = game.LEVELS[level] || game.LEVELS[0];
        sayLine('levelup', { name: def.name, line: def.line }, 3600);
      } catch (e) {}
    }
    function syncStudyIntoGame() {
      var game = getGame();
      if (!game || !bondState) return;
      try {
        chrome.storage.local.get(STUDY_STATS_KEY, function (r) {
          try {
            if (chrome.runtime.lastError) return;
            var stats = (r && r[STUDY_STATS_KEY]) || {};
            // 整份统计传进去：规则层靠 `stats.date` 挡掉**昨天那一格**（统计层落盘是节流的，
            // 跨天时昨天那份还会多活一小段，不挡就是半夜白送一天上限）
            var result = game.applyStudySeconds(bondState, stats, todayKey());
            if (result.gained > 0) { bondState = result.state; persistBond(); }
            renderBond(bondState);
            if (result.leveledUp) { celebrateBond(result.level); }
            else {
              var freshAch = checkAchievements();   // 只结了时长没升级，也可能正好点亮成就
              if (freshAch) celebrateAchievement(freshAch);
            }
          } catch (e) {}
        });
      } catch (e) {}
    }
    // 上课页伴侣写存的档也要实时反映到弹窗（反向同理）—— storage 是唯一真源
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== "local" || !changes[BOND_KEY] || !changes[BOND_KEY].newValue) return;
        var game = getGame();
        if (!game) return;
        try {
          bondState = game.rollDay(changes[BOND_KEY].newValue, todayKey());
          renderBond(bondState);
        } catch (e) {}
      });
    } catch (e) {}

    // 开屏：读共享存档（没有就从旧 localStorage 迁移）→ 结刷课好感 → 打招呼。
    // ⚠️ 必须放在 BOND_KEY 等声明**之后**：var 只提升声明不提升赋值，
    //    放在前面时键名是 undefined —— 存档被写进字面量 "undefined" 键里（实测踩过）。
    try {
      if (getGame()) {
        chrome.storage.local.get([BOND_KEY, STUDY_STATS_KEY], function (r) {
          try {
            if (chrome.runtime.lastError) return;
            var game = getGame();
            var stored = r && r[BOND_KEY];
            if (stored) {
              // 尺度换算（PAST_SCALES）在 rollDay 里做一次；做过就必须落盘，
              // 否则「旧版满格」那一格每次开面板重算、纪念成就永远点不亮。
              var wasVersion = Number(stored.bondVersion) || 1;
              bondState = game.rollDay(stored, todayKey());
              if (wasVersion < game.BOND_VERSION) {
                persistBond();          // 换算过就钉住版本，别每次开面板重算一遍
                checkAchievements();    // 「旧版满格」在这一步点亮，不必等下一次摸头
              }
            } else {
              var legacy = null;
              try { legacy = JSON.parse(localStorage.getItem(LEGACY_BOND_KEY) || "null"); } catch (e2) {}
              bondState = game.rollDay(legacy, todayKey());
              persistBond();   // 迁到共享位建档（旧档从此只读）
            }
            var stats = (r && r[STUDY_STATS_KEY]) || {};
            var settle = game.applyStudySeconds(bondState, stats, todayKey());
            if (settle.gained > 0) { bondState = settle.state; persistBond(); }
            renderBond(bondState);
            if (settle.leveledUp) celebrateBond(settle.level);
            // 「今天已经刷了 N 分钟」只报**今天**那一格 —— 统计层落盘是节流的，
            // 跨天时昨天那份还会多活一小段，不比对 date 就是早上第一句便在骗人。
            var mins = String(stats.date || '') === todayKey() ? Math.floor((Number(stats.activeSeconds) || 0) / 60) : 0;
            if (mins >= 5 && mascot && !mascot.getAttribute("data-busy")) {
              // 30 是**口气**的分档（到「熟络」那一档才开始道谢），不是台词：台词全在规则层那两族里
              sayLine(bondState.affection >= 30 ? "dailyHigh" : "daily", { mins: mins }, 3200);
            }
          } catch (e) {}
        });
      }
    } catch (e) {}

    // 拖拽：按住就能拖着走，松手弹回去（不永久改变布局，免得下次打开位置乱了）
    var dragging = false, dragMoved = false, suppressClick = false;
    var startX = 0, startY = 0, moveX = 0, moveY = 0;
    // 记住按下前的位移：拖动按 delta 移动，取消时恢复原 translate
    var grabDX = 0, grabDY = 0, baseLeft = 0, baseTop = 0, originTranslate = "";
    if (mascot) {
      mascot.addEventListener("pointerdown", function (ev) {
        if (ev.button !== 0) return;
        // ⚠️ 按在工具条上不算拖：pointer capture 会把后续 click 的目标改成 .pet，
        // 于是 closest(".pet-tools") 变 null，连点换装就被误判成"戳她"。
        if (ev.target && ev.target.closest && ev.target.closest(".pet-tools")) return;
        newSeq(1200, true);
        dragging = true;
        dragMoved = false;
        startX = ev.clientX; startY = ev.clientY; moveX = 0; moveY = 0;
        originTranslate = mascot.style.translate || getComputedStyle(mascot).translate || "";
        var rc = mascot.getBoundingClientRect();
        grabDX = ev.clientX - rc.left;      // 按在人物身上的哪个位置
        grabDY = ev.clientY - rc.top;
        baseLeft = rc.left;
        baseTop = rc.top;
        mascot.classList.add("dragging");
        try { mascot.setPointerCapture(ev.pointerId); } catch (e) {}
      });
      mascot.addEventListener("pointermove", function (ev) {
        if (!dragging) return;
        var dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (!dragMoved && Math.sqrt(dx * dx + dy * dy) < 6) return;
        dragMoved = true;
        // 基于按下时的屏幕位置计算 delta，保留原有 translate，不跳回左上角。
        var p = putPosition(baseLeft + dx, baseTop + dy);
        moveX = p.x; moveY = p.y;
      });
      mascot.addEventListener("pointerup", function () {
        if (!dragging) return;
        dragging = false;
        mascot.classList.remove("dragging");
        suppressClick = dragMoved;
        if (dragMoved) {
          // 松手就停在这儿并记住 —— 用户要能把她挪到不挡事的地方
          try { localStorage.setItem(POS_KEY, Math.round(moveX) + "," + Math.round(moveY)); } catch (e) {}
          setPose("happy", 900); addMood(3);
        }
      });
      mascot.addEventListener("pointercancel", function () {
        dragging = false;
        dragMoved = false;
        suppressClick = false;
        mascot.classList.remove("dragging");
        mascot.style.translate = originTranslate;
      });
    }

    // 运行状态：跑起来时呼吸变快 + 说一句；停下来回到常态
    // ⚠️ 首屏那一次同步**只跟状态、不开口**：打开小窗时并没有发生"开始/停下"，
    //    却每次都补一句「收工，歇会儿吧」，把同一刻刚报的「今天一起刷了多久」顶掉。
    document.addEventListener("omitone:run", function (ev) {
      if (!mascot) return;
      var spoken = ev && !ev.omitoneInitial;
      if (ev.detail) {
        // 这一行不能省：闲置轮换 / 闲聊都靠 data-busy 让位，
        // CSS 里呼吸加快也是它；拆文件时漏掉，运行中照样会自己换装搭话。
        mascot.setAttribute("data-busy", "1");
        setPose("happy", 1600);
        if (spoken) sayLine("start", null, 2600);
      } else {
        mascot.removeAttribute("data-busy");
        if (spoken) sayLine("stop", null, 2600);
      }
    });

  } catch (e) {}
})();



(function omPetSceneRole() {
  try {
    var imBack = document.getElementById("imBack");
    if (imBack) imBack.addEventListener("click", function () {
      location.href = chrome.runtime.getURL("popup/popup.html");
    });
    // 「让她回来」由 omFancy 中的共享入口处理。
// 戳一戳：只在沉浸式窗口里可点（弹窗里保持 pointer-events:none，绝不挡操作）
var petEl = document.getElementById("mascot");
var petBubble = document.getElementById("mascotBubble");
var pokeIdx = 0;
var lastPokeLine = "";
// ⚠️ 台词只有一份真源（popup/pet-game.js 的 SAY.poke）。这里原来抄了第二份 POKES，
//   于是"改了一处另一处不动" —— 精简窗口和精美小窗说的从来不一样（批次 64 收掉的）。
function nextPokeLine() {
  var g = self.OmitonePetGame;
  if (!g || typeof g.pickLine !== "function") return "";
  var l = String(g.pickLine("poke", {}, null, lastPokeLine) || "");
  if (l) lastPokeLine = l;
  return l;
}
// ⚠️ 精美模式下点击统一由 omFancy 接管（摸头心心 / 连戳躲闪 / 三句一聊）。
// 两边都挂 click 的后果是互相抢姿态：一个要 happy，另一个在 happy/sit 之间翻，
// 看起来就是"点了表情不对"。这里只给**精简模式**兜底 —— 那套 omFancy 整段不启动。
if (petEl && document.documentElement.getAttribute("data-ui") !== "fancy" && !document.body.classList.contains("im")) {

  petEl.addEventListener("click", function (ev) {
    ev.stopPropagation();
    pokeIdx = (pokeIdx + 1) % 2;
    petEl.setAttribute("data-pose", pokeIdx === 0 ? "happy" : "sit");
    var pokeLine = nextPokeLine();
    if (petBubble && pokeLine) {
      petBubble.textContent = pokeLine;
      petBubble.classList.add("show");
      clearTimeout(petEl._pokeTimer);
      petEl._pokeTimer = setTimeout(function () { petBubble.classList.remove("show"); }, 2200);
    }
  });
}

// 视线跟随（带死区 + 120ms 节流）：只有角度明显变了才动，
// 否则手抖一下它就疯狂转头 —— 那是"传感器"，不是"活的"。
if (petEl) {
  var lastAngle = 0;
  var gazeTick = null;
  document.addEventListener("mousemove", function (ev) {
    if (document.documentElement.getAttribute("data-motion") === "eco") return;
    if (gazeTick) return;
    gazeTick = setTimeout(function () { gazeTick = null; }, 120);
    var r = petEl.getBoundingClientRect();
    var ang = Math.atan2(ev.clientY - (r.top + r.height / 2), ev.clientX - (r.left + r.width / 2));
    if (Math.abs(ang - lastAngle) < 0.35) return;      // 死区约 20°
    lastAngle = ang;
    var inner = petEl.querySelector(".pet-inner");
    if (inner) inner.style.translate = (Math.cos(ang) * 1.6).toFixed(1) + "px " + (Math.sin(ang) * 1.2).toFixed(1) + "px";
  }, { passive: true });

  // 25 秒没搭理它 → 伸个懒腰（一次性，然后继续呼吸）
  var idleTimer = null;
  var resetIdle = function () {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () {
      if (petEl.style.display === "none" || petEl._bookOpen || petEl.classList.contains("dragging") ||
          petEl.getAttribute("data-busy") || Date.now() < Number(petEl._busyUntil || 0) ||
          document.documentElement.getAttribute("data-motion") === "eco") return;
      petEl.classList.add("yawn");
      setTimeout(function () { petEl.classList.remove("yawn"); }, 1000);
    }, 25000);
  };
  resetIdle();
  petEl.addEventListener("click", resetIdle);
}

  } catch (e) {}
})();
