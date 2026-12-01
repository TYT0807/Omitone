/**
 * 递归走查整棵跳过的目录 —— 唯一真源。
 *
 * 「掩码只许有一份」的同一族规矩（AGENTS §2 #18）：四把递归走查尺
 * （check.js 的 JS 收集、check.js 的 HTML script 引用、publish-audit 的
 * 未跟踪文件走查、audit-md-tables 的 git 不可用兜底走查）原先各自手抄
 * `['node_modules', '.git', 'dist', '.debug-profile', '.workbuddy']`，
 * `.qoder/`（Qoder 应用的 worktree 目录，里面是整仓旧副本）谁都没排，
 * 于是每次自检都对着旧构建副本多扫一百多份 JS。
 *
 * 各走查尺自己的**额外**排除（check.js 排 `src/` 是切片不是独立文件、
 * audit-md-tables 排 `legacy/` 是死代码目录）留在各自文件里并写明理由 ——
 * 共享清单只收「scratch 与生成物」这一层交集。
 */
'use strict';

var SCRATCH_DIRS = ['node_modules', '.git', 'dist', '.debug-profile', '.workbuddy', '.qoder'];

function isScratch(name) {
  return typeof name === 'string' && SCRATCH_DIRS.indexOf(name) !== -1;
}

function selfTest() {
  var bad = [];
  var REQUIRED = ['node_modules', '.git', 'dist', '.debug-profile', '.workbuddy', '.qoder'];
  // a. 六枚必需条目逐个在列（将来加目录改这里 + 共享清单各一处）
  REQUIRED.forEach(function (d) {
    if (SCRATCH_DIRS.indexOf(d) === -1) bad.push('必需条目不在列：' + d);
  });
  // b. isScratch 认得自己的每一枚
  SCRATCH_DIRS.forEach(function (d) {
    if (!isScratch(d)) bad.push('isScratch 没认出自己的条目：' + d);
  });
  // c. 阴性对照：真源码目录、空串与前缀陷阱一律不许命中
  ['src', 'tools', 'libs', 'popup', 'docs', 'legacy', 'resources', 'notes', 'dist-old',
   '', 'node_modulesX', '.workbuddy2', '.qoder2', '.gitignore'].forEach(function (d) {
    if (isScratch(d)) bad.push('阴性对照被误伤：' + JSON.stringify(d));
  });
  // d. 无重复
  var seen = {};
  SCRATCH_DIRS.forEach(function (d) {
    if (seen[d]) bad.push('重复条目：' + d);
    seen[d] = true;
  });
  // e. 每枚都是非空字符串
  SCRATCH_DIRS.forEach(function (d) {
    if (typeof d !== 'string' || !d) bad.push('条目不是非空字符串：' + String(d));
  });
  return bad;
}

module.exports = { SCRATCH_DIRS: SCRATCH_DIRS, isScratch: isScratch, selfTest: selfTest };

if (require.main === module) {
  var bad = selfTest();
  if (bad.length) {
    console.log('scratch-dirs 自检未通过：\n  ' + bad.join('\n  '));
    process.exitCode = 1;
  } else {
    console.log('[ok] scratch-dirs 自检 5 组格全对（清单 ' + SCRATCH_DIRS.length +
      ' 枚：' + SCRATCH_DIRS.join(' / ') + '）');
  }
}
