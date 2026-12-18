/**
 * 小角色的成长小游戏 —— 好感度 / 等级 / 刷课时长（规则层）。
 *
 * 定位与边界（和 pet.js 的既有原则完全同向）：
 *   - 数据全部本地：好感度存 chrome.storage.local 的 `omitonePetBond`（弹窗与上课页
 *     共享同一份，真源在 content.js 的写入侧）；刷课时长来自 content.js
 *     写进 chrome.storage 的 `omitoneStudyStats`（只读消费）；
 *   - 对刷课逻辑零反向影响：没有任何代码路径从这里写回调度/答题状态；
 *   - 本文件放**纯规则与立绘池**（都是数据，可被 Node 测试），存取与演出在 pet.js
 *     与 content.js 里。立绘池放这里是因为**两处都要用**：弹窗的立绘册 + 上课页她自己换装。
 *
 * 拓展点（想加内容就是加数据，不是改逻辑）：
 *   - 加等级   → LEVELS 加一行（min 是好感度门槛；只准**往后追加**，勿动老门槛）；
 *     ⚠️ 改了**已有**门槛或 RULES.max = 尺度变更，必须同时往 PAST_SCALES 追加一代（见那里的注释），
 *     否则老存档会当着用户的面从"很熟"退回"生疏"；
 *   - 加台词   → 情境话（她自己开口 / 打招呼 / 被戳 / 开工收工）加进 SAY，按时段分桶的就
 *     六个桶各加一句，按好感阶段分化的加进 `SAY.idleBond` 三池（两族由 `pickIdleLine` 并池抽，
 *     **界面不许自己补兜底**）；摸头那句按等级加进 PAT_LINES 那一组。全部**保持短句**（见那里的⚠️）；
 *   - 加立绘   → ART 的三个池子按**像素核实**归类加一行（勿按文件名前缀猜，见那里的⚠️）；
 *   - 加成就   → ACHIEVEMENTS 加一行（id/name/desc/need/line），**并且**给 achHint 补一支
 *     （新的 need 种类没有进度句，界面那一格就只会空着）；
 *   - 调手感   → RULES 一处（摸头上限 / 每日刷课转化上限 / 每多少分钟一点）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OmitonePetGame = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── 规则表 ──────────────────────────────────────────────────────────
  // ⚠️ 摸头与刷课的**配比**就是这游戏的手感，别顺手调回旧值。
  //   旧写法是「摸头每天 20 次 / 每 30 分钟折 1 点 / 刷课每天 10 点」—— 摸头十几秒就能戳满
  //   20 次，刷课要**坐满 5 个小时**才拿得到 10 点，于是"陪得久"反而比"手勤"涨得慢
  //   （用户反馈：刷课涨的经验远远慢于摸头）。现在反过来：摸头只是**打招呼**（每天 6 次，
  //   够表达心意），刷课才是**陪伴的主账**（每 10 分钟 1 点，每天 15 点 = 2.5 小时封顶，
  //   正常刷一晚就能拿满）。
  var RULES = {
    max: 240,                 // 好感度上限（1.3.0 首发 100；加到 240 是给老档留出继续养的空间）
    patAffection: 1,          // 每次有效摸头的好感度
    patDailyCap: 6,           // 每日有效摸头次数（之后摸头只有演出 + 一句实话，不再涨）
    studyMinutesPerPoint: 10, // 每刷课 10 分钟折 1 点好感
    studyPointsDailyCap: 15,  // 刷课每日最多贡献的好感（= 150 分钟封顶）
    memoryPairs: 6,           // 记忆翻牌的对数（= 卡片数 / 2）
    gameDailyReward: 1        // 记忆翻牌每天**首胜**的好感（第二局起纯玩，不涨）
  };

  // ── 等级表（按 min 升序；line 是升级时她会说的话）────────────────────
  // ⚠️ 前六级门槛勿动：老存档（上限 100 时代）按这套门槛点亮等级，改了等于当着
  //    用户的面降级。加等级只准**往后追加**。
  var LEVELS = [
    { min: 0,  name: '初识',     line: 'Ciallo～(∠・ω< )⌒☆ 刚见面，请多指教' },
    { min: 15, name: '打招呼',   line: '叮，算成功加上好友啦 (๑•̀ㅂ•́)و✧' },
    { min: 30, name: '熟络',     line: '挨着你挂机还挺自在 (｡･ω･｡)' },
    { min: 50, name: '亲近',     line: '已经习惯跟你组队刷课了 (≧∇≦)ﾉ' },
    { min: 70, name: '挚友',     line: '刷再晚也有我帮你看哨 (｀・ω・´)' },
    { min: 90, name: '形影不离', line: '你的屏幕哪儿，我就在哪儿 (っ´ω`c)' },
    { min: 140, name: '心有灵犀', line: '哇库哇库，不用说话都懂 (✧ω✧)' },
    { min: 200, name: '岁月同行', line: '满级搭档，一路没掉过线 (ﾉ´ヮ`)ﾉ*:･ﾟ✧' },
    // 追加两档：门槛仍落在 `RULES.max = 240` 之内 ⇒ **不构成尺度变更**，不许往 PAST_SCALES 补一代
    //   （那一格只记"当年见过多少分"，补错等于替老档凭空改成绩）。
    { min: 215, name: '长夜同守', line: '灯留着，我陪你肝到底 (๑•̀ㅂ•́)و' },
    { min: 232, name: '往后都在', line: '默契拉满了，后面还长 (ˊ˘ˋ*)♡' }
  ];

  // ── 存档版本与迁移（**「更新绝不让她从很熟退回生疏」就靠这一族**）──────────
  // 为什么非要版本号：这份存档只有一个入口 —— 所有读写都过 rollDay，而 rollDay 是
  //   「缺字段补默认值 + 钳区间」的写法。默认值对**新增字段**是对的，对**改过的尺度**是错的。
  // 已经踩过一次的实例：1.3.0 把上限由 100 提到 240、六档追加成八档。当年刷满 100 的老档
  //   今天读出来是「100 / 240，下一级还差 40 点」—— 好感条从满格变两成。称号没退
  //   （前六道门槛没动），但"我们到过那里"在界面上一点痕迹都不留，用户读到的就是突然生疏了。
  // 规矩：**改 RULES.max 或 LEVELS 里已有的门槛**，就在这里追加一格 PAST_SCALES，
  //   然后跑 `npm run pet-game:test` —— 那条「黄金老档绝不掉级」断言会替你算每一档。
  var BOND_VERSION = 2;
  // 每格描述**那一版写下**的存档尺度：max = 当时的上限，levelMins = 当时那几档的门槛（**逐字抄下史实**），
  //   grant = 补给"当年到过那个上限"的人的纪念成就 id（改上限不该没收旧成绩）。
  // ⚠️ levelMins 必须**独立成一份**，不许在测试里从 LEVELS 前 N 条现推 —— 现推等于"代码和自己比"，
  //   谁改了已有门槛两边一起变，那条「黄金老档绝不掉级」就永远抓不到。它是数据，测试拿它跟 LEVELS 对账。
  // ⚠️ 记账方向容易搞反：**离开**第 N 代时才补第 N 代这一格、同时把上面的 BOND_VERSION 抬到 N+1。
  //   所以下次再提上限，是往这里追加 `{ version: 2, max: 240, levelMins: [...八条...], grant: '...' }`，
  //   并把 BOND_VERSION 改成 3 —— 不许改第 1 代那一格（那是史实，改了等于篡改别人已经拿到的成绩）。
  var PAST_SCALES = [
    { version: 1, max: 100, levelMins: [0, 15, 30, 50, 70, 90], grant: 'oldCeiling' }
  ];

  // ── 摸头台词（按等级一组，随机抽一句；不含升级台词——那由 LEVELS.line 出）──
  // ⚠️ 每级**至少三句**：等级门槛低的几级是用户绝大多数时间待的地方，两组（旧值）
  //   在一下午的连戳里必然撞重复 —— 用户说的"翻来覆去就那两句"（2026-11-15）。
  var PAT_LINES = [
    [
      '谢啦，别太用力呀 (*/ω＼*)',
      '嗯，摸起来还挺舒服',
      '稍微有点痒，嘻嘻 (≧◡≦)',
      '刚组队，还不太熟呢',
      '玛卡巴卡，这是打招呼吗',
      '收到你的摸头信号啦',
      'Ciallo～(∠・ω< )⌒☆',
      '别戳脸颊，会变圆的 (・ε・)',
      '稍微轻一点点哦 (´･ω･`)',
      '初次摸头，反应有点慢'
    ],
    [
      '今天又来点我啦 (｡･ω･)ﾉ',
      '摸摸回血中，再按两下',
      '你一上线我就来精神了',
      '就这个力道，刚好 (b´∀`*)',
      '哇库哇库，好感度跳一下',
      '经验值微弱上涨中',
      '哈喽哈喽，摸到我啦 (≧▽≦)',
      '亚达哟，别揉太乱 ( >ω< )',
      '算熟了一点点吧 (・∀・)',
      '叮，摸头互动已触发'
    ],
    [
      '你手心挺暖和的 (´︶`*)',
      '想摸再戳一下也行',
      '这样挂机挺踏实的',
      '悄悄给你叠个欧气 buff',
      '玛卡巴卡，烦恼清零',
      '摸头充能，进度条快跑',
      '嗯哼，手感不错哦 (ゝ∀･)',
      '蹭蹭你的手心 (๑´ڡ`๑)',
      '今天也顺顺利利的 (｡•̀ᴗ-)✧',
      '挨着你坐着挺安心'
    ],
    [
      '嗯哼，最喜欢这下 (≧◡≦)',
      '刷累了？摸两下缓口气',
      '随便摸，我血条厚得很',
      '头发理好了，请开始吧',
      '亚达哟，发型要乱啦 (≧д≦)',
      '收到指令，继续帮你盯着',
      '欧拉欧拉，摸头连击',
      '嘿嘿，被摸到了 (๑>؂<๑)',
      '摸完继续推课吧 (•̀ᴗ•́)و',
      '跟你待着挺放松的'
    ],
    [
      '有你在，题都不算事',
      '今晚接着往下平推 (｀・ω・´)',
      '摸完脑子清快多了',
      '这点肝度洒洒水啦',
      '欧拉欧拉，网课拿下',
      '触发暴击，心情值拉满',
      'Ciallo～(∠・ω< )⌒☆',
      '搭档摸头，战力加倍 (๑•̀ㅂ•́)و✧',
      '困了就靠一会儿哦 (´-ω-`)',
      '刷课路上稳稳的'
    ],
    [
      '挂多久我都在这儿',
      '每天跟你组队挺开心 (ﾉ´ヮ`)ﾉ',
      '手刚抬起我就预判到了',
      '不说话，这么挂着就行',
      '灵魂绑定，甩不掉我啦',
      '哇库哇库，配合满分',
      '玛卡巴卡，贴贴一下 (づ｡◕‿‿◕｡)づ',
      '一直都在，没跑远哦',
      '默契值正在狂飙 (✧ω✧)',
      '屏幕这头永远有我'
    ],
    [
      '不用开麦，我都懂 (｡•́︿•́｡)',
      '并肩挂机，莫名带劲',
      '老搭档了，一摸就懂',
      '进度我盯着，你玩去吧',
      '玛卡巴卡，心意同步',
      '战术摸头，收到收到',
      '哇库哇库，心照不宣',
      '不用多说，眼神到位 (｀・ω・´)',
      '一起扛过好多节啦',
      '这波摸头很懂行'
    ],
    [
      '肝到几点我都在 (๑•̀ㅂ•́)و',
      '往后也请多指教啦 (≧∇≦)ﾉ',
      '刷到这步真不容易',
      '没把我当工具人，谢啦',
      '满级羁绊可不是吹的',
      '这一路算通关老手了',
      'Ciallo～(∠・ω< )⌒☆',
      '这么久了，还是你 (´；ω；`)',
      '陪伴时长拉得够够的',
      '走过好多课的搭档'
    ],
    [
      '灯下就咱们俩，挺好',
      '困了没？我再盯一节',
      '这会儿的夜，熬着就过',
      '手搭上来我就不慌 (´･ω･`)',
      '深夜防困 buff 已开启',
      '别怕，我替你守着夜',
      '玛卡巴卡，夜还长呢',
      '陪你熬过这一阵 (｀・ω・´)',
      '灯光下坐着挺暖的',
      '熬夜也有人照应着'
    ],
    [
      '不用客气，老熟人了',
      '再硬的章，双排也短 (๑•̀ㅂ•́)و✧',
      '摸一下就行，快去忙吧',
      '终极形态，默契拉满',
      '往后每一课都陪你刷',
      '哇库哇库，长线搭档',
      'Ciallo～(∠・ω< )⌒☆',
      '以后也请多多关照 (｡･ω･｡)',
      '老队友稳稳靠得住',
      '走到哪儿都算一起的'
    ]
  ];

  // ── 摸头到顶时的那句实话 ───────────────────────────────────────────
  // 「点了没反应」的一半真相就在这里：到顶之后好感条确实不动了。不说明，用户读到的
  // 就是"她坏掉了"（2026-11-15 现场实测：patsToday 顶在 20，之后每次摸头只剩演出）。
  // ⚠️ 台词里**不许写死次数** —— 那个数归 RULES.patDailyCap 管，写进句子里就会过期。
  var PAT_CAP_LINES = [
    '今天摸头 CD 满了，明天再涨 (´･ω･`)',
    '再摸只晃不涨啦，明天再来',
    '陪我多刷会儿，比摸头涨得快 (๑•̀ㅂ•́)و',
    '手不酸吗，明天再接着摸 (｡･ω･)ﾉ',
    '今天额度到顶了，明天再涨',
    '玛卡巴卡，今日摸头已封顶，明天再续',
    '摸头体力耗尽啦，明天满血再战 (≧◡≦)',
    '再点我也是白点哦，明天再摸',
    '陪我多挂一会儿，明天再刷摸头',
    '电量清零，明天再充摸头 (っ´ω`c)'
  ];

  // ── 闲置台词（刷课页她偶尔自己开口；与摸头分开，因为摸头那句是"回应"）──
  // ⚠️ 全部保持短句：她在页面上的气泡有行数上限，长句会被裁 —— 用户说过的"一大坨"就是这么来的。
  // ⚠️ 这一份是**展平后的对照表**，真源在下面 SAY.idle 的六个时段桶里 —— 别往这里单独加句子
  //   （两份真源必然分叉，批次 61 的立绘池就是这个教训）。原先它只有 7 句平池，每 15 秒
  //   问一拍、十几分钟就把同一句撞第二次，用户读到的"话太少太单一"就是这个（2026-11-15）。
  var IDLE_LINES = [];

  // ── 时段（她的话按它分桶；上课页与小窗共用同一套边界）──────────────────
  // ⚠️ 边界以**这张判据**为准，别按感觉改：凌晨 0–4 / 早上 5–9 / 中午 10–13 /
  //   下午 14–17 / 晚上 18–21 / 深夜 22–23。
  var PERIODS = ['dawn', 'morning', 'midday', 'afternoon', 'evening', 'night'];

  /** 钟点 → 时段名。hour 不是数（或没传）就用**本地钟**，与 dayKeyOf 同一口径。 */
  function periodOf(hour) {
    var h = Number(hour);
    if (!isFinite(h)) h = new Date().getHours();
    h = ((Math.floor(h) % 24) + 24) % 24;
    if (h <= 4) return 'dawn';
    if (h <= 9) return 'morning';
    if (h <= 13) return 'midday';
    if (h <= 17) return 'afternoon';
    if (h <= 21) return 'evening';
    return 'night';
  }

  // ── 台词池（加内容 = 在这里加句子，不改任何逻辑）────────────────────────
  // 为什么写在规则层而不是两个界面里：她是同一个角色，弹窗里见过的话，页面上也该说；
  //   分两处写必然分叉（批次 61 的立绘池就是同样的教训，POKES 一度在 pet.js 里有两份）。
  // `idle` / `greet` 按时段分桶（六个桶的名字必须与 PERIODS 一一对应，测试盯着这条）；
  // 其余是平池。
  // ⚠️ 全部短句；不许写死次数／时长（那些数归 RULES 管，写进句子就会过期）。
  var SAY = {
    // 上课页她偶尔自己开口（每 15 秒问一次"该不该说"，真说约 75 秒最多一句）
    idle: {
      dawn: [
        '这个点还亮着灯，我陪你一会儿',
        '再撑十分钟就去睡，好不好 (´･ω･`)',
        '夜里静悄悄的，就咱们两个',
        '困了就先下线，我在这儿守着',
        '灯留一盏，觉也得去睡呀',
        '凌晨修仙党，注意护肝呀 (｀・ω・´)',
        '玛卡巴卡，该闭眼存档睡觉啦',
        '这么早还没睡，眼皮打架了吧 (｡･ω･｡)',
        '凌晨的空气好安静，我看着呢',
        '撑不住就趴会儿，别硬扛'
      ],
      morning: [
        '早上好，今天先开哪一节副本 (≧∇≦)ﾉ',
        '刚起床就开刷，行动力拉满',
        '先喝口水，再开刷也不迟',
        '早上的脑子最好使，冲呀 (๑•̀ㅂ•́)و✧',
        '早安，今日份经验值开始累积',
        '哇库哇库，新的一天开刷咯',
        'Ciallo～(∠・ω< )⌒☆ 早呀',
        '清晨刷课，状态应该很在线',
        '慢慢醒神，先热身一节吧'
      ],
      midday: [
        '这一节看了有一会儿了吧',
        '中午了，干饭人该点外卖啦 (๑´ڡ`๑)',
        '别一边吃饭一边死盯屏幕',
        '上午的进度条推得挺稳',
        '中午不睡，下午挂机容易崩溃',
        '干饭时间到，视频我替你看着',
        '饭点到啦，先填饱肚子要紧 (｡･ω･｡)',
        '吃饱了才有力气推下一章',
        '午间小憩一下，醒了再继续'
      ],
      afternoon: [
        '下午最容易掉线犯困，撑住 (´-ω-`)',
        '要不要站起来伸个懒腰',
        '这一节的重点我帮你记着呢',
        '进度条走得很稳，继续保持',
        '下午茶时间，补充点糖分吧 (≧◡≦)',
        '困意来袭，深呼吸回口血',
        '午后容易走神，我帮你盯着',
        '动动手腕，别一直僵着坐',
        '哇库哇库，下午场稳步推进'
      ],
      evening: [
        '晚上啦，今晚还打算推几节',
        '吃完晚饭再刷，不急这一会儿',
        '今天的日常任务快攒满了哦 (｡•̀ᴗ-)✧',
        '我把小灯给你留着，慢慢来',
        '晚间黄金档，刷课效率翻倍',
        '夜幕降临，进入专注挂机模式',
        '晚饭消化得差不多了吧 (´︶`*)',
        '傍晚适合安静坐着推进度',
        '玛卡巴卡，晚间局开张啦'
      ],
      night: [
        '挺晚了，收个尾就去睡觉吧',
        '再刷一节就下线，拉勾说好的 (´･ω･`)',
        '这个点还在，我陪你打完这局',
        '剩下的明天再刷也完全来得及',
        '深夜模式开启，别肝太狠啦',
        '差不多该洗洗睡，明天再战',
        '夜深啦，别把眼睛熬酸了 (｡･ω･｡)',
        '这一节完事就准备休息吧',
        '晚安预警，别太晚下线哦'
      ]
    },
    // ── 按**好感阶段**分化的自言自语（用户点名：不同阶段的对话也分化一下）──
    // 为什么还要加一族：上面六个桶说的是"几点"，八档谁待着都是那几句 —— 熟没熟看不出来。
    //   这一族说"熟到什么程度"，与时段桶**并成一个池**抽（见 `pickIdleLine`）。
    // ⚠️ 三池都必须与 `SAY.idle` 的句子的**字面不重叠**：重叠了 `from` 归因就会指错桶，
    //   而测试按 `from` 断"阶段那一族真的走到过"。
    idleBond: {
      new: [
        '还在摸索你的刷课习惯，多担待',
        '这一节我陪你从头开始看',
        '我还不太会插嘴，你忙你的',
        '刚才是不是不小心点错啦 (・ω・)',
        '慢慢来，我不催进度条',
        '新手村刚起步，咱们稳着来',
        '有什么需要尽管点我，随时待命',
        '刚搭上伴，还在适应节奏呢',
        '不急不急，一步一步来就好'
      ],
      close: [
        '你的套路我记下了，先易后难',
        '累了就吱一声，我接着往下看',
        '这一章好像卡过两次了哦 (・∀・)',
        '今天推图比昨天快了一点',
        '我盯着呢，你放心摸鱼一小会儿',
        '配合越来越顺手，默契加一',
        '你去忙别的，这里交给我把关',
        '熟悉你的操作习惯啦 (≧◡≦)',
        '刷课节奏越来越顺了呢'
      ],
      deep: [
        '不用说，我知道你要先刷哪一节',
        '这种硬骨头章节，咱们熬得过去',
        '手一放上来我就知道你累不累',
        '别急着赶路，今天的份够多啦',
        '夜深了，剩下的进度我来盯着',
        '老战友了，闭着眼都知道节奏',
        '有我在后排辅助，你尽管放心',
        '默契早就有了，稳稳当当 (๑•̀ㅂ•́)و✧',
        '难啃的节也一起推过好几轮啦'
      ]
    },
    // 小窗刚打开那句（见面）
    greet: {
      dawn: [
        '哈欠，这个点还没休息呀 (´-ω-`)',
        '凌晨我陪你，但别熬太久哦',
        '哟，深夜修仙玩家上线啦',
        '这么晚还来，我一直醒着呢',
        '玛卡巴卡，凌晨好呀 (・ω・)',
        '这会儿上线，是还没睡吗',
        '轻手轻脚来报到啦 (｡･ω･｡)',
        '凌晨伴侣已就位，别太累'
      ],
      morning: [
        '哦哈哟，今天也一起刷课吧 (≧∇≦)ﾉ',
        '来啦，先坐下喝口水',
        '早安，今天的视频已就位',
        '哇库哇库，准时上线报道',
        'Ciallo～(∠・ω< )⌒☆ 早安呀',
        '早起上线，精神头不错嘛',
        '早上好，今天打算刷哪门',
        '晨光上线，准备开刷啦 (๑•̀ㅂ•́)و'
      ],
      midday: [
        '中午好，进度条接着往前走',
        '来啦，午饭吃饱了没 (๑´ڡ`๑)',
        '午间上线，顺便消消食吧',
        '中午好呀，准备开刷哪一门',
        '哈喽，中午也来挂机啦',
        '午饭后上线，刚好歇会儿看屏',
        '中午好，我在这儿等半天啦',
        '午间报到，接着往下推 (｡•̀ᴗ-)✧'
      ],
      afternoon: [
        '下午好，最容易犯困的时段呢',
        '你来啦，正好陪我一起挂机',
        '午后好呀，打起精神冲一冲',
        '来得正好，这一节刚开播',
        '下午好，一起撑过困倦期 (｀・ω・´)',
        '午后上线，来点活力吧',
        '嘿咻，下午场终于来人啦',
        '下午好，进度条等着呢'
      ],
      evening: [
        '晚上好，今晚还剩几节没清',
        '来啦，我正守着这一节呢',
        '晚上好呀，开启晚间刷课局',
        '欢迎回来，进度一直没落下',
        '傍晚好，今晚也一起坐着 (｡･ω･｡)',
        '晚上好，准备收尾还是续刷',
        '来啦，晚间灯亮起来咯',
        '晚上好，我随时在旁边看着'
      ],
      night: [
        '这么晚还在学习，太拼了吧',
        '夜里安静，正好一口气刷题',
        '夜深啦，再推一节就休息吧',
        '晚间加班局，我陪你坐一会儿',
        '晚上好，夜猫子上线啦 (≧◡≦)',
        '这么晚还来，注意休息哦',
        '夜里好呀，我帮你守着屏',
        '晚间报到，稳稳推完这一节'
      ]
    },
    // 连戳她（每三下换一句；原先 4 句而且在 pet.js 里有两份真源）
    poke: [
      '哎呀，别一直戳我啦 ( >ω< )',
      '在看视频呢，别打扰我',
      '再戳我就要闪现跳走咯',
      '好啦好啦，刷课要紧呀',
      '手指头点这么快不累吗',
      '亚达哟，那里很痒的啦 (≧д≦)',
      '玛卡巴卡，别戳脸颊会变圆',
      '再戳要触发反击机制咯',
      '戳一下就够啦，贪心鬼 (・ε・)',
      '嗯？戳我干嘛呀 (｡･ω･)'
    ],
    // 连戳到躲开那一下（比 poke 更"躲"一点）
    dodge: [
      '别戳啦，我去旁边躲会儿',
      '嘿咻，完美闪避一下下 (ﾉ´ヮ`)ﾉ',
      '戳多了我真要闹脾气咯',
      '走位走位，戳不到我吧',
      '触发敏捷闪避，溜了溜了',
      '嗖地躲开，戳空了吧 (≧▽≦)',
      '闪现拉开身位，安全 (｀・ω・´)',
      '躲到角落偷笑一下 (๑>؂<๑)'
    ],
    moodHigh: [
      '哇库哇库，心情好想转个圈',
      '今天状态拉满，顺风局 (๑•̀ㅂ•́)و✧',
      '有你在，什么题都不在话下',
      '干劲十足，想再多刷一节',
      '玛卡巴卡，开心到飞起啦',
      '士气大振，今天效率超高',
      'Ciallo～(∠・ω< )⌒☆ 好心情',
      '心情值满格，转一圈 (≧∇≦)ﾉ',
      '今天格外顺手，赞啦'
    ],
    moodLow: [
      '有点低落，陪我挂会儿机嘛',
      '稍微有点累，你来了就好 (´･ω･`)',
      '别把我一个人丢在后台呀',
      '让我把头埋一会儿回回血',
      '能量条见底了，求摸摸充电',
      '挂机太久没人理，有点寂寞',
      '情绪有点蔫，求抱抱 (｡•́︿•́｡)',
      '趴着缓一缓，别走太远'
    ],
    start: [
      '开工啦，你尽管忙你的 (๑•̀ㅂ•́)و',
      '副本开启，我不随便插话',
      '跑起来了，我帮你盯着',
      '全速前进，自动刷课启动',
      '收到指令，开始自动推图',
      '引擎点火，出发咯 (≧∇≦)ﾉ',
      '开始挂机，交给我看哨',
      '进度车发车啦，坐稳哦'
    ],
    stop: [
      '收工啦，快去歇口气吧',
      '暂停挂机，起来走两步',
      '这一轮结束，喝口水润润嗓',
      '存档完成，休息一下吧 (｡･ω･｡)',
      '战斗暂停，辛苦啦',
      '先停一停，眼睛歇会儿',
      '这波先到这儿，缓口气',
      '挂机暂歇，随时再开 (´︶`*)'
    ],
    // 深夜开窗的那句劝睡（一天里最多打一次招呼，池子给它是为了别永远同一句）
    nightWarn: [
      '这么晚还没睡，别熬太久呀',
      '凌晨啦，剩下的明天再刷吧',
      '我可以陪你，但你得去睡觉 (´･ω･`)',
      '防沉迷提醒，该闭眼休息了',
      '熬夜掉血太快，快去睡觉觉',
      '别太拼啦，身体要紧哦',
      '夜深了，早点睡才有力气',
      '催睡上线，快去躺平吧'
    ],
    // ── 大事那几句（批次 65）──
    // 这三族原先**各只有一句**，而且弹窗与上课页**各抄一份一模一样的**（「好感度达到「X」！Y」
    // 在两处出现过）。批次 64 立的规矩是"真源只有一份"，这一族把那份补齐。
    // `{name}` / `{line}` / `{mins}` 由 `fill` 从 ctx 填 —— **填不出就回空串**：
    // 「升到「」啦 —— 」这种半句话比不说话坏，用户会以为她坏了。
    levelup: [
      '好感升到「{name}」啦！{line}',
      '咱们解锁「{name}」了，{line}',
      '叮，进阶「{name}」—— {line}',
      '关系升级为「{name}」！{line}'
    ],
    achievement: [
      '叮！解锁「{name}」—— {line}',
      '成就达成「{name}」！{line}',
      '「{name}」奖杯收入囊中，{line}',
      '点亮「{name}」啦：{line}'
    ],
    // 「今天一起刷了 N 分钟」：好感度不到 30 与到了 30 是两种口气 ——
    // 原来是同一句后面接一个三元（「，有你真好。」/「～」），那是半个真源，现在各成一族。
    daily: [
      '今天已经一起刷了 {mins} 分钟啦',
      '累计 {mins} 分钟，进度稳得很',
      '今天陪你挂了 {mins} 分钟呢',
      '一起跑了 {mins} 分钟，真不错'
    ],
    dailyHigh: [
      '今天爆肝 {mins} 分钟啦，有你真好',
      '刷满 {mins} 分钟，这波战绩超神',
      '陪你肝了 {mins} 分钟，我一直在',
      '居然 {mins} 分钟了，辛苦啦搭档'
    ],
    // 按季节嘟囔（弹窗里那棵树/那片雪跟着它换话；原先在 pet.js 里另有一份）
    season: {
      spring: [
        '花开的时候，最适合挂机刷课',
        '春天到啦，每天都要攒点进度',
        '窗外的风软软的，刚刚好 (´︶`*)',
        '听见窗外有小鸟在叫呢',
        '春困秋乏，打起精神别睡着',
        '哇库哇库，春天和刷课很配哦',
        'Ciallo～(∠・ω< )⌒☆ 春日好',
        '春风吹得人懒洋洋的呢'
      ],
      summer: [
        '天热记得多喝水，别中暑啦',
        '冰激凌化了就不好吃咯 (๑´ڡ`๑)',
        '今天也好热，吹着空调撑住呀',
        '我帮你把小窗户开一条缝',
        '夏日炎炎，正好在屋里吹风挂机',
        '西瓜配网课，夏天的标配',
        '暑气重，记得补充水分哦',
        '空调房里刷课，爽歪歪 (≧◡≦)'
      ],
      autumn: [
        '落叶踩起来咯吱响，好解压',
        '天气转凉啦，记得加件外套',
        '秋天的晚上最适合静静刷课',
        '凉风一吹，我就有点想打盹 (´-ω-`)',
        '秋天到了，收获学分的季节',
        '秋高气爽，刷题手感都变好了',
        '披件薄衫，秋夜很舒服呢',
        '秋风起，坐着看课挺惬意'
      ],
      winter: [
        '手好冷呀，但还想陪你坐着',
        '外面好冷，窝在被窝里刷课吧',
        '这个点还能坐得住，太强了 (๑•̀ㅂ•́)و✧',
        '给你留了半杯热水，快暖暖手',
        '冬天就适合躲在屋里攒进度',
        '玛卡巴卡，搓搓手继续看课',
        '冬日暖炉感，不想出门啦 (｡･ω･｡)',
        '裹紧小毯子，继续稳稳刷'
      ]
    },
    // 记忆翻牌赢了一局（她看全程，赢了替你高兴一句；不写死步数/秒数，那些是成绩不是台词）
    gamewin: [
      '全都对上了，这记忆力绝了 (✧ω✧)',
      '翻得又快又稳，操作满分',
      '哇库哇库，和我一样记性好',
      '再来一局吗，我随时奉陪',
      '轻松通关，不愧是你呀 (≧∇≦)ﾉ',
      '完美连击，这局赢得漂亮',
      '哇，眼光准得像开了挂',
      '顺手拿下，再来一把不 (๑•̀ㅂ•́)و'
    ]
  };

  // 把六个时段桶展平成 IDLE_LINES（对照表 / 粗判用），保持单一真源在 SAY.idle。
  for (var _pi = 0; _pi < PERIODS.length; _pi++) {
    IDLE_LINES = IDLE_LINES.concat(SAY.idle[PERIODS[_pi]] || []);
  }

  /** 把"最近说过的"从池子里挑出去。`exclude` 允许是**一句**或**一个数组**（最近几句）。
   *  ⚠️ 全被排除时照旧回原池 —— 记账记太严把她说成一句话都不说，比重复一句更难看待。 */
  function dropRecent(list, exclude) {
    if (!exclude) return list;
    var banned = [].concat(exclude).map(String);
    if (!banned.length) return list;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (banned.indexOf(String(list[i])) < 0) out.push(list[i]);
    }
    return out.length ? out : list;
  }

  /** 从一个池子里抽一句模板，避开她上一句刚说过的（连着两句一模一样 = 用户读到的"卡带"）。 */
  function pickFrom(list, rnd, exclude) {
    if (!list || !list.length) return '';
    if (list.length === 1) return String(list[0]);
    var pick = typeof rnd === 'function' ? rnd : Math.random;
    var idx = Math.floor(pick() * list.length);
    if (exclude && String(list[idx]) === String(exclude)) {
      idx = (idx + 1 + Math.floor(pick() * (list.length - 1))) % list.length;
    }
    return String(list[idx] || '');
  }

  /** 把 `{name}` 这类占位换成 ctx 里的同名字段。
   *  ⚠️ **任何一个占位拿不到值就回空串**（调用方据此什么都不说）：
   *  「升到「」啦 —— 」这种半句话在用户眼里是"她坏了"，比闭嘴难看得多。 */
  function fill(tpl, ctx) {
    var out = String(tpl || '');
    var miss = false;
    out = out.replace(/\{([A-Za-z_]\w*)\}/g, function (whole, key) {
      var v = ctx ? ctx[key] : undefined;
      if (v === undefined || v === null || String(v) === '') { miss = true; return whole; }
      return String(v);
    });
    return miss ? '' : out;
  }


  /**
   * 抽一句台词。
   * @param {string} name   SAY 里的格子名：'idle' / 'greet' 按时段分桶，'season' 按季节分桶，
   *                        其余是平池
   * @param {Object} ctx    `{hour}` 定时段、`{bucket}` 直接点名要哪一格（季节用）；
   *                        时段桶的 hour 不是数就用本地钟。
   *                        带占位的那几族（levelup / achievement / daily…）在这里给 `{name}`
   *                        `{line}` `{mins}` 传值 —— **缺一个就整句不说**。
   * @param {Function} rnd  可注入的随机源（测试要确定性），默认 Math.random
   * @param {string} exclude 她上一句**说出来**的话 —— 连着两句一模一样，用户读到的是"卡带"。
   *                        ⚠️ 比的是**填完之后**的句子：exclude 里存的是她说过的那一句，
   *                        拿没填的模板去比等于永远不撞带，重复就是这么漏回去的。
   * @returns {string} 台词；**空串 = 这一格池子空的／占位缺值**，调用方据此什么都不说
   */
  function pickLine(name, ctx, rnd, exclude) {
    var pool = SAY && SAY[name];
    if (!pool) return '';
    var c = ctx || {};
    // 点名点错了格（比如给季节传了个 'rainy'）也给空串 —— 少说一句不出事，
    // 硬凑一句不相干的才是把"她说话很怪"造出来。
    var list = Array.isArray(pool) ? pool : (pool[String(c.bucket || '') || periodOf(c.hour)] || []);
    if (!list.length) return '';
    var pick = typeof rnd === 'function' ? rnd : Math.random;
    var n = list.length;
    var idx = Math.floor(pick() * n);
    if (idx >= n) idx = n - 1;
    var line = fill(list[idx], c);
    if (n === 1 || !line || !exclude || String(line) !== String(exclude)) return line;
    var alt = fill(list[(idx + 1 + Math.floor(pick() * (n - 1))) % n], c);
    // 备选填不出（缺值）就用第一选 —— 别为了避重把她憋成一句话都不说
    return alt || line;
  }

  /** 好感等级 → 自言自语那三池的名字。**拿不到等级就回空串**（调用方据此只走时段池），
   *  不许把"不知道熟不熟"猜成"初识" —— 那会让老档在界面上突然说起生分话。 */
  function bandOf(level) {
    var lv = Number(level);
    if (!isFinite(lv) || lv < 0) return '';
    if (lv <= 2) return 'new';
    if (lv <= 5) return 'close';
    return 'deep';
  }

  /**
   * 自言自语选句：把「几点」与「熟到什么程度」两族并成一个池。
   * 真源只有 `SAY.idle` 与 `SAY.idleBond` 两格 —— **界面不许自己补兜底**，
   * 两格都抽不出就回空串，调用方这一拍什么都不说。
   * @param {Object} ctx `{hour}` 定时段（不传走本地钟）、`{level}` 定阶段（`displayLevelOf` 的结果）
   * @param {Function} rnd 可注入的随机源（测试要确定性），默认 Math.random
   * @param {string|Array} exclude **最近说过的**（一句或几句）—— 并池之后两族会抽到同一格，
   *        只挡上一句不够：`dawn` 抽到阶段那一格、`midday` 抽时段、`night` 又抽回同一格，
   *        用户读到的是三句里的两句重复，而按时段断言"三句不同"的测试会随机红。
   * @returns {{line: string, period: string, band: string, from: string}}
   *          `from` = 'bond'（阶段那一族抽的）/ 'period'（时段那一族）/ ''（没抽出来）
   */
  function pickIdleLine(ctx, rnd, exclude) {
    var c = ctx || {};
    var period = periodOf(c.hour);
    var band = bandOf(c.level);
    var per = (SAY.idle && SAY.idle[period]) || [];
    var bnd = (band && SAY.idleBond && SAY.idleBond[band]) || [];
    var line = String(pickFrom(dropRecent(per.concat(bnd), exclude), rnd) || '');
    if (!line) return { line: '', period: period, band: band, from: '' };
    return { line: line, period: period, band: band, from: bnd.indexOf(line) >= 0 ? 'bond' : 'period' };
  }


  // ── 立绘池（服装 / 表情 / 姿势）──────────────────────────────────────
  // 为什么在规则层而不是弹窗里：上课页那位伴侣（content.js）也要随机换装，
  // 两边必须共用同一份真源 —— 抄两份的结果就是"弹窗里见过的衣服，页面上永远见不到"。
  //
  // 「装」只走服装 —— 表情和动作是另一回事，混在一起用户会看不出规律。
  //
  // ⚠️ **文件前缀不可信**（2026-10-31 逐张看图核实的结论）：
  //   pet-e2~e6 画的是围巾大衣/浴衣/睡衣/雨衣/制服外套 —— 是**服装**不是表情；
  //   pet-i5~i8 画的是生气/哭/鼓脸/满足 —— 是**表情**不是姿势；
  //   pet-e7~e10 画的是坐姿/挥手/趴姿/伸懒腰 —— 是**姿势**不是表情。
  //   美术的命名和内容是错位的，分类只能以像素为准 —— 别"看着前缀顺手纠正"回去，
  //   `tools/check.js` 第 20 项「立绘池守卫」会拦住池子之间的交叉与漏项。
  //   ⚠️ 那个守卫按 `var SKINS = [` 这个形状、按**双引号文件名**在本文件里读它们 ——
  //   改写法（换单引号 / 换成对象 / 搬去别的文件）它会点名，那是它故意留的，不是它坏了。
  var SKINS = ["pet.png",
    "pet-1.png", "pet-2.png", "pet-3.png", "pet-4.png",
    "pet-5.png", "pet-6.png", "pet-7.png", "pet-8.png",
    "pet-9.png", "pet-10.png",
    "pet-11.png", "pet-12.png", "pet-13.png", "pet-14.png",
    "pet-15.png", "pet-16.png",
    "pet-17.png", "pet-18.png", "pet-19.png", "pet-20.png",
    "pet-21.png", "pet-22.png",
    "pet-23.png", "pet-24.png", "pet-25.png", "pet-26.png",
    "pet-27.png", "pet-28.png",
    "pet-29.png", "pet-30.png", "pet-31.png", "pet-32.png",
    "pet-33.png", "pet-34.png",
    "pet-35.png", "pet-36.png", "pet-37.png", "pet-38.png",
    // e2~e6：像素核实是服装（大衣/浴衣/睡衣/雨衣/制服外套），从原「表情」池移过来
    "pet-e2.png", "pet-e3.png", "pet-e4.png", "pet-e5.png", "pet-e6.png",
    // 39~42：批次 113 本地生图（女仆/女巫/咖啡厅/宇航服），按 pet.png 参图产的同风格
    "pet-39.png", "pet-40.png", "pet-41.png", "pet-42.png"];   // 48 套服装
  // 「表」走表情：同一身默认制服下的另一张脸。e1 = 默认制服的平和脸（基座）。
  var FACES = ["pet-e1.png",
               "pet-i5.png", "pet-i6.png", "pet-i7.png", "pet-i8.png",
               "pet-e11.png", "pet-e12.png",
               "pet-e13.png", "pet-e14.png", "pet-e15.png",
               "pet-e16.png", "pet-e17.png",
               "pet-e18.png", "pet-e19.png", "pet-e20.png",
               "pet-e21.png", "pet-e22.png", "pet-e23.png",
               "pet-e24.png", "pet-e25.png", "pet-e26.png",
               "pet-e27.png", "pet-e28.png", "pet-e29.png", "pet-e30.png"];   // 25 张表情
  var POSES = ["pet.png", "pet-i1.png", "pet-i2.png", "pet-i3.png", "pet-i4.png",
               "pet-e7.png", "pet-e8.png", "pet-e9.png", "pet-e10.png",
               "pet-i9.png", "pet-i10.png",
               "pet-i11.png", "pet-i12.png",
               "pet-i13.png", "pet-i14.png",
               "pet-i15.png", "pet-i16.png", "pet-i17.png",
               "pet-i18.png", "pet-i19.png", "pet-i20.png",
               "pet-i21.png", "pet-i22.png", "pet-i23.png",
               "pet-i24.png", "pet-i25.png", "pet-i26.png", "pet-i27.png"];  // 28 个姿势（全部是**默认装束**画的；
                                                              // i1 虽像卫衣装，但它没有换装语义，归姿势）
  // 页面上她**自己动**的那几个小动作（不占素材，全是 CSS 形变，动画名在 content.js 的样式里）。
  // 弹窗那侧的动作库（ANIMS）是给人点的，这一份是给她自己排的 —— 时长短、不抢视线。
  var MOTIONS = ["tilt", "hop", "spin", "wiggle", "stretch"];
  // 「医生」体检那两身行头 —— **不新增素材**，取的就是 SKINS 里已有的两张（白大衣 pet-e2 / 制服外套 pet-e6）。
  // 阶段语义照用户那句「诊断穿医生装 → 修复中穿侦探装 → 修完换其他衣服」：
  //   diagnose = 读数、给结论（医生）
  //   repair   = 她正动手查这一条线（侦探）
  //   收尾     = 回到用户自己挑的那一身 —— 这一族**只临时改图，绝不写 OUT_KEY/SRC_KEY 存档**，
  //              否则用户选好的衣服会被体检悄悄换掉（批次 61 那一族「换姿势把衣服一起换了」同形）。
  // ⚠️ file 必须是 SKINS 里已有的那张：写一张池外的图，立绘册看不到她却能穿到她身上，
  //    而第 20 项「孤儿立绘」那一格会当场点名（那是它该红的形状）。
  var ROLES = {
    doctor: { name: '医生', file: 'pet-e2.png', prop: '🩺', ms: 12000 },
    detective: { name: '侦探', file: 'pet-e6.png', prop: '🕵️', ms: 12000 }
  };
  var ART = { SKINS: SKINS, FACES: FACES, POSES: POSES, MOTIONS: MOTIONS, ROLES: ROLES };

  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

  /** 本地时区 YYYY-MM-DD（跨天判定用；用户半夜刷课要算当天，不许用 UTC） */
  function dayKeyOf(ms) {
    var d = new Date(ms);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  /** 某天的「昨天」的 dayKey（连续见面判定用；跨夏令时的误差可容忍，只影响连击一天） */
  function prevDayKeyOf(todayKey) {
    var t = new Date(todayKey + 'T00:00:00').getTime();
    if (!isFinite(t)) return '';
    return dayKeyOf(t - 86400000);
  }

  /** 当前等级下标（LEVELS 按 min 升序，取最后一个满足门槛的） */
  function levelOf(affection) {
    var lv = 0;
    for (var i = 0; i < LEVELS.length; i++) if (affection >= LEVELS[i].min) lv = i;
    return lv;
  }

  /** 界面该显示哪一档 —— **只升不降**的棘轮。
   *  levelOf 是纯函数，门槛一改就会当着用户的面倒退；peakLevel 记的是历史上到过的那一档，
   *  取大值。上限拿 LEVELS.length 兜一道：万一将来删档，界面按数组取元素不许越界。 */
  function displayLevelOf(state) {
    var lv = levelOf(state ? Number(state.affection) || 0 : 0);
    var peak = state ? Number(state.peakLevel) || 0 : 0;
    return Math.max(lv, Math.min(peak, LEVELS.length - 1));
  }

  /** 棘轮：到过的分数与档位只往上记，永不回退（rollDay / onPat / applyStudySeconds 各拨一次） */
  function bumpPeak(next) {
    if (next.affection > next.peakAffection) next.peakAffection = next.affection;
    var lv = levelOf(next.affection);
    if (lv > next.peakLevel) next.peakLevel = lv;
    return next;
  }

  /** 把更早版本写下的存档换算到当前尺度（就地改，rollDay 里调一次）。
   *  ⚠️ 换算**不许动 affection** —— 把 100 悄悄乘成 240 是凭空送分，用户一眼看出不对，
   *  而且下一次上限再变时这笔账就彻底算不清了。当年满格过这件事记在 legacyCeil，
   *  由「旧版满格」那枚纪念成就去说。
   *  @returns {Object} next（同一个对象） */
  function migrateBond(next) {
    var from = Number(next.bondVersion) || 1;   // 没写版本号 = 版本化之前那份档，按第 1 代尺度处理
    for (var i = 0; i < PAST_SCALES.length; i++) {
      var sc = PAST_SCALES[i];
      // 只认"这份档是哪一代尺度写下的"那一条：第 N 代的用户见过的是第 N 代的天花板，
      // 更老的世代早被它盖过去了（拿 affection 去比旧旧上限会白送纪念）。
      if (sc.version !== from) continue;
      if (sc.grant && next.affection >= sc.max) next.legacyCeil = sc.max;
    }
    next.bondVersion = BOND_VERSION;
    return bumpPeak(next);
  }

  /** 跨天兜底：任何读写前都过一遍 —— 日期变了就重置每日配额，字段缺失补默认值。
   *  ⚠️ 新增存档字段必须在这里补携带，否则下次读写会被这层重建静默丢掉。 */
  function rollDay(state, todayKey) {
    var s = state && typeof state === 'object' ? state : {};
    var next = {
      affection: clamp(Number(s.affection) || 0, 0, RULES.max),
      day: String(s.day || ''),
      patsToday: Number(s.patsToday) || 0,
      studyPointsToday: Number(s.studyPointsToday) || 0,
      countedSeconds: Number(s.countedSeconds) || 0,
      // ── 成就/长线统计（1.3.0 起）──
      totalPats: Number(s.totalPats) || 0,
      totalStudyMinutes: Number(s.totalStudyMinutes) || 0,
      nightPats: Number(s.nightPats) || 0,
      streakDays: Number(s.streakDays) || 0,
      lastMetDay: String(s.lastMetDay || ''),
      ach: (s.ach && typeof s.ach === 'object' && !Array.isArray(s.ach)) ? s.ach : {},
      // ── 版本与棘轮 ──
      bondVersion: Number(s.bondVersion) || 1,
      peakAffection: Math.max(0, Number(s.peakAffection) || 0),
      peakLevel: clamp(Number(s.peakLevel) || 0, 0, LEVELS.length - 1),
      legacyCeil: Math.max(0, Number(s.legacyCeil) || 0),
      // ── 记忆翻牌（每天首胜 +1；最佳纪录是棘轮，只往上记）──
      memoryWins: Number(s.memoryWins) || 0,
      memoryBestMoves: Math.max(0, Number(s.memoryBestMoves) || 0),
      memoryBestSeconds: Math.max(0, Number(s.memoryBestSeconds) || 0),
      memoryRewardDay: String(s.memoryRewardDay || '')
    };
    if (next.day !== todayKey) {
      next.day = todayKey;
      next.patsToday = 0;
      next.studyPointsToday = 0;
      // ⚠️ 水位必须跟着归零 —— 统计层的 `activeSeconds` **每天从零重算**（见 libs/study-stats.js
      //   的 recordActivity），水位不跟着归零就永远算不出"今天新增的那一段"：
      //   2026-11-15 现场实测 countedSeconds 32400（历日折掉的）撞上新一天 activeSeconds 1532
      //   → pending 恒 0 → **刷课好感一天都没加过**（studyPointsToday 一直是 0），
      //   而摸头那天已经加了 20。这就是"刷课涨得远远慢于摸头"的另一半根因。
      next.countedSeconds = 0;
    }
    // 配额计数本身也要钉在 [0, 上限] —— 上限是**会改的数**（1.3.0 把每日摸头从 20 降到 6）。
    // 不钳的话：老档里 `patsToday: 18` 的用户升级后今天一次都不涨（配额早"用完"了），
    // 而负数（垃圾存档／手改）会让 `patsToday < 上限` 恒真，**摸头次数直接突破上限**。
    next.patsToday = clamp(next.patsToday, 0, RULES.patDailyCap);
    next.studyPointsToday = clamp(next.studyPointsToday, 0, RULES.studyPointsDailyCap);
    next.countedSeconds = Math.max(0, next.countedSeconds);
    return migrateBond(next);
  }

  // ── 成就（纯装饰：解锁只多一句台词和一格亮灯，不影响任何功能）────────
  // need 是达标条件；evaluate 时逐条对照统计字段。加成就 = 这里加一行。
  var ACHIEVEMENTS = [
    { id: 'pat100',    name: '摸头百斩',  desc: '累计摸头 100 次',
      need: { pats: 100 },          line: '摸了一百下，习惯成自然啦 (≧◡≦)' },
    { id: 'pat500',    name: '摸头宗师',  desc: '累计摸头 500 次',
      need: { pats: 500 },          line: '五百下啦，你的手我一摸就认得' },
    { id: 'study600',  name: '刷课搭子',  desc: '累计陪伴刷课 10 小时',
      need: { studyMinutes: 600 },  line: '十小时了，都是咱俩的挂机时光' },
    { id: 'study3600', name: '肝帝战友',  desc: '累计陪伴刷课 60 小时',
      need: { studyMinutes: 3600 }, line: '六十小时，全是肝出来的默契 (๑•̀ㅂ•́)و' },
    { id: 'streak7',   name: '周常全勤',  desc: '连续 7 天都见面',
      need: { streakDays: 7 },      line: '连续一周上线，这波默契稳了' },
    { id: 'streak30',  name: '月度老友',  desc: '连续 30 天都见面',
      need: { streakDays: 30 },     line: '整整一个月，你早就是日常啦 (｡･ω･｡)' },
    { id: 'night20',   name: '熬夜修仙',  desc: '累计 20 次凌晨（0-5 点）摸头',
      need: { nightPats: 20 },      line: '凌晨还在呀，早点睡，我守着' },
    { id: 'fullDayPats', name: '今日摸满', desc: '一天之内摸满 6 次有效摸头',
      need: { patsToday: 6 },       line: '今天份全吃下啦，记在本本上' },
    { id: 'fullDayStudy', name: '满格肝度', desc: '单日刷课好感拿满 15 点（150 分钟）',
      need: { studyPointsToday: 15 }, line: '一路推到现在，今天辛苦啦 (≧∇≦)ﾉ' },
    { id: 'springDay', name: '春日开局',  desc: '在春天（3-5 月）来摸摸她',
      need: { season: 'spring' },   line: 'Ciallo～(∠・ω< )⌒☆ 春天来啦' },
    { id: 'summerDay', name: '盛夏同坐',  desc: '在夏天（6-8 月）来摸摸她',
      need: { season: 'summer' },   line: '大热天也一起撑过来了 (｀・ω・´)' },
    { id: 'autumnDay', name: '秋日落叶',  desc: '在秋天（9-11 月）来摸摸她',
      need: { season: 'autumn' },   line: '踩着秋风来啦，哇库哇库' },
    { id: 'firstSnow', name: '初雪约定',  desc: '在下雪的季节（12-2 月）来摸摸她',
      need: { season: 'winter' },   line: '今年第一场雪，一起看啦 (｡•̀ᴗ-)✧' },
    // peakLevel 是只升不降的棘轮（bumpPeak）：哪怕好感条后来被别的口径重算，"到过顶"不会作废。
    // need 引 LEVELS.length 而不是写死 9 —— 以后再追加档位时这一枚自动跟着指向新的最高档。
    { id: 'peakTop',   name: '登顶时刻',  desc: '到过最高的那一档',
      need: { peakLevel: LEVELS.length - 1 }, line: '最高档位拿下，咱俩真厉害' },
    // 纪念成就：不靠统计点亮，只认「版本化之前那份档当年在上限上刷满过」（见 migrateBond）。
    // 改上限不该没收旧成绩 —— 那一百点不是没发生过，是当时的天花板就在那儿。
    { id: 'oldCeiling', name: '旧版满格', desc: '在好感上限还是 100 的年代刷到过顶',
      need: { legacyCeiled: true }, line: '旧时代的满格回忆，我还记着呢' }
  ];

  function seasonOf(todayKey) {
    var m = Number(String(todayKey || '').slice(5, 7));
    if (m >= 3 && m <= 5) return 'spring';
    if (m >= 6 && m <= 8) return 'summer';
    if (m >= 9 && m <= 11) return 'autumn';
    return 'winter';
  }

  /** 记一次「今天见过面」：同一天多次只算一次，跨天连续则连击 +1，断了归 1 */
  function touchDay(state, todayKey) {
    if (!state || state.lastMetDay === todayKey) return state;
    state.streakDays = (state.lastMetDay === prevDayKeyOf(todayKey)) ? (state.streakDays || 0) + 1 : 1;
    state.lastMetDay = todayKey;
    return state;
  }

  /** 对照成就表，返回**新达标且尚未点亮**的成就（不写状态，markAchievements 才写） */
  function evaluateAchievements(state, todayKey) {
    var out = [];
    if (!state || typeof state !== 'object') return out;
    var lv = levelOf(state.affection);
    var season = seasonOf(todayKey);
    for (var i = 0; i < ACHIEVEMENTS.length; i++) {
      var a = ACHIEVEMENTS[i];
      if (state.ach && state.ach[a.id]) continue;
      var met = false;
      if (a.need.pats != null) met = (state.totalPats || 0) >= a.need.pats;
      else if (a.need.studyMinutes != null) met = (state.totalStudyMinutes || 0) >= a.need.studyMinutes;
      else if (a.need.streakDays != null) met = (state.streakDays || 0) >= a.need.streakDays;
      else if (a.need.nightPats != null) met = (state.nightPats || 0) >= a.need.nightPats;
      else if (a.need.season != null) met = season === a.need.season;
      else if (a.need.peakLevel != null) met = (state.peakLevel || 0) >= a.need.peakLevel;
      else if (a.need.patsToday != null) met = (state.patsToday || 0) >= a.need.patsToday;
      else if (a.need.studyPointsToday != null) met = (state.studyPointsToday || 0) >= a.need.studyPointsToday;
      // 只认迁移时记下的那一格 —— 统计层永远算不出"当年的上限"，不许拿现在的数凑。
      else if (a.need.legacyCeiled) met = (Number(state.legacyCeil) || 0) > 0;
      if (met) out.push(a);
    }
    return out;
  }

  /** 把已解锁的成就写进存档（id → 解锁那天的 dayKey） */
  function markAchievements(state, ids, todayKey) {
    if (!state || !state.ach) state.ach = {};
    for (var i = 0; i < ids.length; i++) {
      if (!state.ach[ids[i]]) state.ach[ids[i]] = todayKey;
    }
    return state;
  }

  var SEASON_CN = { spring: '春天', summer: '夏天', autumn: '秋天', winter: '冬天' };

  /** 未点亮成就旁边那句**活的进度**（界面只显示，不再自己写判据）。
   *  ⚠️ 新增 `need` 种类必须在这里补一支 —— 界面以前用一句写死的「（等冬天）」兜底，
   *  于是任何新 kinds 都会被标成"等冬天"这种假话。测试里「每枚未点亮成就都要出话」拦这个，
   *  认不出来时返回空串（宁可那一格只显示说明，也不显示错的进度）。 */
  function achHint(state, a) {
    if (!a || !a.need || !state) return '';
    var n = a.need;
    function num(v) { var x = Number(v); return isFinite(x) && x > 0 ? x : 0; }
    function tenthsOfHours(mins) { return Math.floor(mins / 6) / 10; }   // 保留一位小数的"小时"
    if (n.pats != null) return '（' + Math.min(num(state.totalPats), n.pats) + '/' + n.pats + '）';
    if (n.studyMinutes != null) {
      return '（' + tenthsOfHours(num(state.totalStudyMinutes)) + ' / ' + Math.round(n.studyMinutes / 60) + ' 小时）';
    }
    if (n.streakDays != null) return '（' + Math.min(num(state.streakDays), n.streakDays) + '/' + n.streakDays + ' 天）';
    if (n.nightPats != null) return '（' + Math.min(num(state.nightPats), n.nightPats) + '/' + n.nightPats + '）';
    if (n.peakLevel != null) return '（曾到过 ' + Math.min(num(state.peakLevel) + 1, LEVELS.length) + ' / ' + LEVELS.length + ' 级）';
    if (n.patsToday != null) return '（今天 ' + Math.min(num(state.patsToday), n.patsToday) + '/' + n.patsToday + ' 次）';
    if (n.studyPointsToday != null) return '（今天 ' + Math.min(num(state.studyPointsToday), n.studyPointsToday) + '/' + n.studyPointsToday + ' 点）';
    if (n.legacyCeiled) return '（老存档才有）';   // 这一枚现在拿不到，直说，别留一个永远点不亮的坑
    if (n.season != null) return '（等' + (SEASON_CN[n.season] || '那个季节') + '）';
    return '';
  }

  /**
   * 记一次摸头。
   * @param {string} [lastLine] 她上一句刚说过的话 —— 传进来就**不会再抽到同一句**
   *   （连戳时两句一模一样，用户读到的是"卡带"；不传等于旧行为）
   * @returns {{state, gained, leveledUp, level, line}}
   *   line = 这次摸头她要说的话：升级时说等级台词，否则说本级摸头台词（可能为空串）
   */
  function onPat(state, todayKey, now, lastLine) {
    var next = rollDay(state, todayKey);
    var beforeLevel = levelOf(next.affection);
    var gained = 0;
    var line = '';
    var capped = false;
    if (next.patsToday < RULES.patDailyCap) {
      next.patsToday += 1;
      gained = RULES.patAffection;
      next.affection = clamp(next.affection + gained, 0, RULES.max);
    } else {
      capped = true;
    }
    next.totalPats += 1;                                  // 成就统计：每次摸头都算（每日上限只锁好感入账）
    var hour = new Date(now || Date.now()).getHours();    // 凌晨与否看本地钟（dayKey 没有时刻字段）
    if (hour >= 0 && hour < 5) next.nightPats += 1;       // 熬夜修仙
    touchDay(next, todayKey);
    var afterLevel = levelOf(next.affection);
    bumpPeak(next);
    if (afterLevel > beforeLevel) {
      line = (LEVELS[afterLevel] || {}).line || '';
    } else {
      // 到顶那句**优先于**摸头台词池：好感条没动是唯一会被读成"她坏了"的表现，
      // 而池子里任何一句（"再摸一下也可以哦"）都在暗示还有奖励。
      var lines = capped ? PAT_CAP_LINES
        : (PAT_LINES[Math.min(afterLevel, PAT_LINES.length - 1)] || []);
      line = pickFrom(lines, null, lastLine);
    }
    return { state: next, gained: gained, capped: capped,
      leveledUp: afterLevel > beforeLevel, level: afterLevel, line: line };
  }

  /**
   * 把统计到的刷课时长折算成好感度。
   *
   * 水位（countedSeconds）只按**实际转化为分数的秒数**推进 —— 今天被每日上限挡住的部分
   * 还在水位之后，今天之内接着算；**跨天不补**（统计层每天把 activeSeconds 归零，
   * 昨天那些秒数已经读不回来了），所以上限要放在"正常刷一晚课就能拿满"的位置。
   * @param {Object|number} study 统计层那一格 `{date, activeSeconds}`（推荐 —— 跨天的
   *        陈旧统计会被挡掉），或直接给 activeSeconds 数字
   * @returns {{state, gained, leveledUp, level}}
   */
  function applyStudySeconds(state, study, todayKey) {
    var next = rollDay(state, todayKey);
    var s = (study && typeof study === 'object') ? study : { activeSeconds: study };
    var statDay = String(s.date || s.day || '');
    // 统计层落盘是节流的（攒够 20 秒才写一次），跨天时**昨天那一格会多活一小段**。
    // 水位刚跟着归零，这一拍不挡就等于把昨天的时长在新的一天里再折一次 —— 半夜白送一天上限。
    if (statDay && statDay !== todayKey) {
      return { state: next, gained: 0, leveledUp: false, level: levelOf(next.affection) };
    }
    var beforeLevel = levelOf(next.affection);
    var perPointSeconds = RULES.studyMinutesPerPoint * 60;
    var active = Number(s.activeSeconds) || 0;
    // 水位比表还高，只可能是**旧语义**留下的那一格：新语义下 counted 只跟着 pending 走，
    // 永远追不过 activeSeconds。上面那道跨天归零要等零点才生效，而 2026-11-15 16:00
    // 现场实测 countedSeconds 32400 撞上当天 activeSeconds 12840 —— 人已经刷了 3 小时 28 分，
    // studyPointsToday 还是 0（摸头那天加了 6）。不当场捡回来，用户今晚看到的仍是"刷课一分不涨"。
    if (next.countedSeconds > active) next.countedSeconds = 0;
    var pending = Math.max(0, active - next.countedSeconds);
    var earnable = Math.floor(pending / perPointSeconds);
    var room = RULES.studyPointsDailyCap - next.studyPointsToday;
    var allowed = Math.max(0, Math.min(earnable, room));
    next.countedSeconds += allowed * perPointSeconds;
    next.studyPointsToday += allowed;
    next.affection = clamp(next.affection + allowed, 0, RULES.max);
    if (allowed > 0) {
      next.totalStudyMinutes += allowed * RULES.studyMinutesPerPoint;   // 成就统计：只记实际入账的分钟
      touchDay(next, todayKey);
    }
    var afterLevel = levelOf(next.affection);
    bumpPeak(next);
    return { state: next, gained: allowed, leveledUp: afterLevel > beforeLevel, level: afterLevel };
  };

  // ── 记忆翻牌（D 阶段）：发牌与记成绩，全是纯函数 ────────────────────────
  // 卡面用她的**表情池**（FACES）—— 以吉祥物为主角的意思就是牌是她自己的脸。
  // 随机源可注入（测试要确定性；界面传 undefined 走 Math.random）。

  /** 洗牌（Fisher-Yates；rnd 可注入） */
  function shuffleInto(list, rnd) {
    var pick = typeof rnd === 'function' ? rnd : Math.random;
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(pick() * (i + 1));
      // ⚠️ 闸要写成 !(j>=0 && j<len)：NaN 与「<0」「>=len」两个比较全是 false，
      // 写成 j<0||j>=len 时 NaN 会漏过去，swap 就把 undefined 混进牌堆（规则套件实测抓到）。
      if (!(j >= 0 && j < list.length)) j = 0;   // 烂 rnd（越界/恒 NaN）退化为 j=0，别抛异常
      var t = list[i]; list[i] = list[j]; list[j] = t;
    }
    return list;
  }

  /** 发一局牌：从 FACES 挑 memoryPairs 张**互不相同**的脸，各复制一份再洗匀。
   *  @returns {string[]} 长度 = memoryPairs × 2 的文件名数组，每张恰好出现两次 */
  function dealMemoryDeck(rnd) {
    var pool = FACES.slice();
    shuffleInto(pool, rnd);
    var faces = pool.slice(0, Math.min(RULES.memoryPairs, pool.length));
    var deck = faces.concat(faces);
    return shuffleInto(deck, rnd);
  }

  /**
   * 记一局胜利。
   * @returns {{state, gained, leveledUp, level, bestMoves, firstToday}}
   *   gained = 今天首胜才有 RULES.gameDailyReward（第二局起纯玩）；
   *   bestMoves = 这一局是不是**新纪录**（步数更少算更好；同步数比秒）。
   *   ⚠️ 好感已满时首胜照样记这一天（gained 照常返回，只是入账被 clamp 到上限）——
   *   与摸头的既有口径一致，不开"留着以后领"的特殊格。
   */
  function recordMemoryWin(state, todayKey, moves, seconds) {
    var next = rollDay(state, todayKey);
    var mv = Math.max(1, Math.floor(Number(moves) || 0) || 1);
    var sec = Math.max(0, Math.floor(Number(seconds) || 0));
    var beforeLevel = levelOf(next.affection);
    var gained = 0;
    var firstToday = next.memoryRewardDay !== todayKey;
    if (firstToday) {
      next.memoryRewardDay = todayKey;
      gained = RULES.gameDailyReward;
      next.affection = clamp(next.affection + gained, 0, RULES.max);
    }
    next.memoryWins += 1;
    var better = next.memoryBestMoves === 0 ||
      mv < next.memoryBestMoves ||
      (mv === next.memoryBestMoves && sec > 0 && sec < (next.memoryBestSeconds || 0));
    if (better) { next.memoryBestMoves = mv; next.memoryBestSeconds = sec; }
    touchDay(next, todayKey);
    bumpPeak(next);
    var afterLevel = levelOf(next.affection);
    return { state: next, gained: gained, leveledUp: afterLevel > beforeLevel, level: afterLevel,
      bestMoves: better, firstToday: firstToday };
  }

  return {
    RULES: RULES,
    LEVELS: LEVELS,
    BOND_VERSION: BOND_VERSION,
    PAST_SCALES: PAST_SCALES,
    PAT_LINES: PAT_LINES,
    PAT_CAP_LINES: PAT_CAP_LINES,
    IDLE_LINES: IDLE_LINES,
    PERIODS: PERIODS,
    SAY: SAY,
    periodOf: periodOf,
    pickLine: pickLine,
    bandOf: bandOf,
    pickIdleLine: pickIdleLine,
    ART: ART,
    ACHIEVEMENTS: ACHIEVEMENTS,
    dayKeyOf: dayKeyOf,
    prevDayKeyOf: prevDayKeyOf,
    seasonOf: seasonOf,
    levelOf: levelOf,
    displayLevelOf: displayLevelOf,
    migrateBond: migrateBond,
    rollDay: rollDay,
    touchDay: touchDay,
    evaluateAchievements: evaluateAchievements,
    markAchievements: markAchievements,
    achHint: achHint,
    onPat: onPat,
    applyStudySeconds: applyStudySeconds,
    dealMemoryDeck: dealMemoryDeck,
    recordMemoryWin: recordMemoryWin
  };
});
