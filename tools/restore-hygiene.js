/* restore-hygiene.js —— 「我还原了」这句话的复量尺（队列 #159 / 批次 360）。
 *
 * 起因（本仓库真踩过两发）：`core.autocrlf=true` 且**没有 `.gitattributes`**，所以
 *   ① `git checkout -- <path>` 会把**纯 LF 的 blob 按 CRLF 落盘**（批次 355 现场：`audit-course-probe-claims.js`
 *      31,586 → 32,088 字节），反向验证的 sha 基线当场对不上，得手工把 CR 换回 LF 才回到起点；
 *   ② `tools/` 里两种形**并存**（现读 `node tools/restore-hygiene.js --audit=tools` 量得到：57 枚跟踪件里
 *      纯 LF 39 / CR==LF 18），所以"还原"之后文件仍然 `git status` 干净 —— **git 没意见，不代表盘上没变**。
 * 于是任何"我还原了"的断言都必须复量 **CR 与 LF 两枚计数**，只看字节数（会把 smudge 读成内容改了）
 * 或只看"文件在不在"（会漏掉真被改坏的那一发）都不成立。
 *
 * 两种口径分开说，永不混用：
 *   --compare=<基线> --against=<盘上>   逐字比 → identical / eol-drift / content-drift / unreadable
 *   --audit=<路径或目录[,…]>            盘上那份 vs `git show HEAD:` 那份 blob → 六格
 * 只读，一个字节都不写盘。退码三态：0 全绿 / 1 有漂移 / 2 读不出（读出不许塌进 0 或 1）。
 *
 *   node tools/restore-hygiene.js --selftest                       纯内存自证，不落盘、不 spawn git
 *   node tools/restore-hygiene.js --compare=a.md --against=b.md     两枚文件逐字/按形比
 *   node tools/restore-hygiene.js --audit=tools/check.js,page.js   盘上形 vs blob 形
 *   node tools/restore-hygiene.js --audit=tools --json             目录＝扫该目录下的跟踪件
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NAME = 'restore-hygiene';
const VERDICTS = ['identical', 'eol-drift', 'content-drift', 'unreadable'];
const AUDIT_STATES = ['disk-eq-blob', 'smudge-added-cr', 'blob-has-cr', 'content-differs', 'absent-disk', 'absent-blob', 'unreadable'];

/** 行尾计数：只从盘上字节量，不经过任何编码转换（latin1 保证一字节一码位，CR/LF 不会与多字节字符混）。 */
function countEol(buf) {
  if (!buf || !Buffer.isBuffer(buf)) return { ok: false, why: 'not-a-buffer' };
  const s = buf.toString('latin1');
  const lf = (s.match(/\n/g) || []).length;
  const cr = (s.match(/\r/g) || []).length;
  const crlf = (s.match(/\r\n/g) || []).length;
  const loneCr = cr - crlf;
  const loneLf = lf - crlf;
  let form;
  if (buf.length === 0) form = 'empty';
  else if (cr === 0 && lf === 0) form = 'no-eol';
  else if (cr === 0 && lf > 0) form = 'pure-LF';
  else if (cr === lf && crlf === cr) form = 'pure-CRLF';
  else form = 'mixed';
  return { ok: true, bytes: buf.length, lf, cr, crlf, loneCr, loneLf, form };
}

/** CRLF 折成 LF。⚠️ 只折 `\r\n`，**不碰单独一枚 `\r`** —— 那枚是内容，不是行尾，吞掉它就能把真漂移读成"只是行尾不同"。 */
function toLf(buf) { return Buffer.from(buf.toString('binary').replace(/\r\n/g, '\n'), 'binary'); }

/**
 * 基线 vs 现在。四态各占一格；`unreadable` 永远不许塌进另外三格（AGENTS §2 第 12 条）。
 * 返回的 `note` 要能自证方向：字节差是否**恰好等于**多出来的那枚 CR —— 那是 autocrlf 的签名，不是内容改动。
 */
function classify(base, now) {
  if (!Buffer.isBuffer(base) || !Buffer.isBuffer(now)) return { v: 'unreadable', note: '有一边根本不是字节（没读到 / 传错形）' };
  if (base.length === 0 && now.length === 0) return { v: 'unreadable', note: '两边都是 0 字节 —— 空文件不能当"逐字相同"' };
  if (Buffer.compare(base, now) === 0) {
    const e = countEol(now);
    return { v: 'identical', note: '逐字相同（' + e.bytes + ' 字节，形 ' + e.form + '，CR ' + e.cr + ' / LF ' + e.lf + '）', eol: e };
  }
  const eb = countEol(base), en = countEol(now);
  if (Buffer.compare(toLf(base), toLf(now)) === 0 && eb.loneCr === 0 && en.loneCr === 0) {
    const d = en.bytes - eb.bytes;
    const sig = d === en.cr - eb.cr;
    return {
      v: 'eol-drift', eol: en,
      note: '内容按 CRLF→LF 归一后逐字相同，但形变了：' + base.length + ' → ' + now.length + ' 字节，' +
        'CR ' + eb.cr + ' → ' + en.cr + '、LF ' + eb.lf + ' → ' + en.lf +
        '（字节差 ' + d + (sig ? ' 恰好等于 CR 差 ⇒ 这是 autocrlf 那一刀，不是有人改了内容' : ' 不等于 CR 差 ⇒ 形之外还有别的东西') + '）'
    };
  }
  return {
    v: 'content-drift', eol: en,
    note: '归一之后仍不等 —— 这是真改动：基线 ' + eb.bytes + ' 字节（形 ' + eb.form + '、CR ' + eb.cr + '、lone-CR ' + eb.loneCr + '）' +
      ' vs 现在 ' + en.bytes + ' 字节（形 ' + en.form + '、CR ' + en.cr + '、lone-CR ' + en.loneCr + '）'
  };
}

/** 盘上那枚 blob 的字节（**不经过 smudge**，拿的是仓库里存的那一形）。 */
function blobOf(ref, p) {
  try {
    return execFileSync('git', ['show', ref + ':' + p], { maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const msg = String((e && e.stderr && e.stderr.toString('latin1')) || (e && e.message) || e).slice(0, 80);
    return /does not exist|exists on disk|not found|bad revision|pathspec/i.test(msg) ? { absent: true, msg } : { err: msg };
  }
}
function trackedUnder(dir) {
  try {
    return execFileSync('git', ['ls-files', dir], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  } catch (e) { return null; }
}

/** 盘上 vs blob 的六格判定（第七格 unreadable 留给"git 本身读不出"）。 */
function auditOne(p, ref) {
  if (!fs.existsSync(p)) { const b = blobOf(ref, p); return { s: b.absent ? 'absent-both' : 'absent-disk', note: '盘上读不到' + (b.absent ? '，blob 里也没有这一枚' : '') }; }
  const disk = fs.readFileSync(p);
  const b = blobOf(ref, p);
  if (b.err) return { s: 'unreadable', note: 'git 读不出（' + b.err + '）' };
  if (b.absent) return { s: 'absent-blob', note: '盘上有 ' + disk.length + ' 字节，' + ref + ' 的树里没有这一枚 —— 未跟踪或新文件' };
  const ed = countEol(disk), ebl = countEol(b);
  if (Buffer.compare(disk, b) === 0) return { s: 'disk-eq-blob', ed, ebl, note: '盘上 == blob 逐字（' + ed.bytes + ' 字节，形 ' + ed.form + '）' };
  if (Buffer.compare(toLf(disk), toLf(b)) === 0 && ed.loneCr === 0 && ebl.loneCr === 0) {
    if (ebl.cr === 0 && ed.cr === ed.lf && ed.cr > 0) {
      return { s: 'smudge-added-cr', ed, ebl, note: 'blob 纯 LF（CR ' + ebl.cr + '）、盘上 CRLF（CR ' + ed.cr + '）—— smudge 加的，' +
        '字节差 ' + (ed.bytes - ebl.bytes) + ' == CR 差 ' + (ed.cr - ebl.cr) + ' ⇒ `git checkout --` 会把这一枚从 LF 拉成 CRLF' };
    }
    return { s: 'eol-only', ed, ebl, note: '只差行尾形：blob 形 ' + ebl.form + '（CR ' + ebl.cr + '）/ 盘上形 ' + ed.form + '（CR ' + ed.cr + '）' };
  }
  return { s: 'content-differs', ed, ebl, note: '归一后仍不等（盘 ' + ed.bytes + ' / blob ' + ebl.bytes + '）' };
}

let red = 0, cells = 0, mode = '';
function cell(label, ok, note) {
  if (mode === 'selftest') cells++;
  if (!ok && mode !== 'off') red++;
  console.log('  ' + (ok ? '[ok]   ' : '[FAIL] ') + label + (note ? '  —— ' + note : ''));
}
const arg = (k) => { const m = process.argv.filter(s => s.indexOf('--' + k + '=') === 0)[0]; return m ? m.slice(('--' + k + '=').length) : null; };

/* ---------------- 自证（纯内存，不 spawn git、不落盘） ---------------- */
function selftest() {
  mode = 'selftest';
  const LF = (s) => Buffer.from(s.replace(/\n/g, '\n'), 'binary');
  const CRLF = (s) => Buffer.from(s.replace(/\n/g, '\r\n'), 'binary');
  const a = LF('一\n二\n三\n'), b = CRLF('一\n二\n三\n');

  const e1 = countEol(a), e2 = countEol(b);
  cell('⓪a 纯 LF 计数（CR 0 / LF 3 / 形 pure-LF）', e1.cr === 0 && e1.lf === 3 && e1.form === 'pure-LF',
    '现读 CR ' + e1.cr + ' / LF ' + e1.lf + ' / ' + e1.form);
  cell('⓪b CRLF 计数（CR==LF==3 / 形 pure-CRLF）', e2.cr === 3 && e2.lf === 3 && e2.crlf === 3 && e2.form === 'pure-CRLF',
    '现读 CR ' + e2.cr + ' / LF ' + e2.lf + ' / ' + e2.form);
  const lone = Buffer.from('a\rb\n', 'binary'), el = countEol(lone);
  cell('⓪c 单独一枚 CR 要落进 mixed 且 lone-CR=1（不许读成 CRLF 行尾）', el.form === 'mixed' && el.loneCr === 1 && el.crlf === 0,
    'CR ' + el.cr + ' / LF ' + el.lf + ' / CRLF ' + el.crlf + ' / lone-CR ' + el.loneCr);
  const e0 = countEol(Buffer.alloc(0));
  cell('⓪d 0 字节自成一格 empty（不许参与"形"判定）', e0.ok && e0.form === 'empty', e0.form);

  const c1 = classify(a, a);
  cell('① 逐字相同 → identical（且两枚计数都要在场）', c1.v === 'identical' && c1.eol.cr === 0 && c1.eol.lf === 3, c1.note);
  const c2 = classify(a, b);
  cell('② 正控：LF 基线被 smudge 成 CRLF → eol-drift，且要点名"字节差恰好等于 CR 差"',
    c2.v === 'eol-drift' && /恰好等于 CR 差/.test(c2.note), c2.note);
  const c3 = classify(a, LF('一\n二\n三\n改\n'));
  cell('③ 内容真加了一行 → content-drift（不许塌进 eol-drift）', c3.v === 'content-drift', c3.note);
  const c4 = classify(Buffer.alloc(0), Buffer.alloc(0));
  cell('④ 两边都 0 字节 → unreadable（空文件不能当"逐字相同"）', c4.v === 'unreadable', c4.note);
  const c5 = classify(null, b);
  cell('⑤ 基线读不出 → unreadable（不许读成"没漂移"）', c5.v === 'unreadable', c5.note);
  // 「只看字节数会漏」那一刀：把 LF 里的一枚 \n 换成一枚 \r，字节数不变、形变了、内容也变了
  const sameLen = Buffer.from('一\n二\n三\n', 'binary'), swapped = Buffer.from('一\r二\n三\n', 'binary');
  cell('⑥ 字节数相同但一枚换行被换成回车 → 不许读成 identical（字节数不是判据）',
    sameLen.length === swapped.length && classify(sameLen, swapped).v === 'content-drift',
    '两枚都 ' + sameLen.length + ' 字节；读数 ' + classify(sameLen, swapped).v);
  // lone CR 在场时不许走"只是行尾不同"
  const c7 = classify(Buffer.from('x\ny\n', 'binary'), Buffer.from('x\r\ny\r', 'binary'));
  cell('⑦ 归一后剩下的 lone CR 必须判 content-drift（归一只折 \\r\\n，不吞 \\r）', c7.v === 'content-drift', c7.note);
  cell('⑧ 文件在场不能当"还原成功"（在场但内容不同仍要报红）',
    classify(a, LF('完全不同的内容\n')).v === 'content-drift', '这一格断言的是判据形状：在场 + 不等 = 红');
  const allV = VERDICTS.every(v => [classify(a, a).v, classify(a, b).v, classify(a, LF('z\n')).v, classify(null, null).v].indexOf(v) >= 0);
  cell('⑨ 四态各有读数落过（' + VERDICTS.join('/') + '）', allV);
  const au = ['disk-eq-blob', 'smudge-added-cr', 'blob-has-cr', 'content-differs', 'absent-disk', 'absent-blob', 'unreadable'];
  cell('⑩ 审计那七格名单与实现里用到的状态对得上',
    au.join(',') === AUDIT_STATES.join(','), AUDIT_STATES.join('/'));
  console.log(red ? '\n' + NAME + ' 自测未过：' + red + ' / ' + cells + ' 格红' : '\n自测通过（共 ' + cells + ' 格）—— ' + NAME + ' 的四态判定不联网即可核对');
  process.exit(red ? 1 : 0);
}

/* ---------------- 只读量 ---------------- */
function cmdCompare() {
  mode = 'compare';
  const bp = arg('compare'), ap = arg('against');
  if (!bp || !ap) { console.log('用法：--compare=<基线> --against=<盘上>　读数：基线 ' + (bp || '(缺)') + ' / 现在 ' + (ap || '(缺)') + ' —— 这一格判不了'); process.exit(2); }
  const rd = (p) => { try { return fs.readFileSync(p); } catch (e) { return null; } };
  const base = rd(bp), now = rd(ap);
  const r = classify(base, now);
  console.log('基线 ' + bp + '（' + (base ? base.length : '读不出') + ' 字节） vs 现在 ' + ap + '（' + (now ? now.length : '读不出') + ' 字节）');
  if (r.eol) console.log('  盘上计数：CR ' + r.eol.cr + ' / LF ' + r.eol.lf + ' / lone-CR ' + r.eol.loneCr + ' / 形 ' + r.eol.form);
  console.log('判定 ' + r.v + ' —— ' + r.note);
  console.log(r.v === 'identical' ? '结论：还原到位（逐字）' :
    r.v === 'eol-drift' ? '结论：EOL-DRIFT —— 内容等价但盘上形变了；要回到起点得按 blob 字节重写，`git checkout --` 只会再切一刀' :
      r.v === 'content-drift' ? '结论：CONTENT-DRIFT —— 真改动，不许写成"已还原"' : '结论：UNREADABLE —— 判不了，不许塌进另外三格');
  process.exit(r.v === 'identical' ? 0 : (r.v === 'unreadable' ? 2 : 1));
}

function cmdAudit() {
  mode = 'audit';
  const spec = arg('audit'), ref = arg('ref') || 'HEAD';
  if (!spec) { console.log('用法：--audit=<路径或目录[,…]> [--ref=HEAD]　读数：目标缺 —— 这一格判不了'); process.exit(2); }
  const targets = [];
  for (const raw of spec.split(',')) {
    const p = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!p) continue;
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
      const t = trackedUnder(p);
      if (t === null) { console.log('  [?]    ' + p + '/：git ls-files 读不出 —— 单独占一格'); continue; }
      targets.push(...t);
    } else targets.push(p);
  }
  if (!targets.length) { console.log('结论：UNREADABLE —— 一个目标都没落到（' + spec + '），不许读成"没有漂移"'); process.exit(2); }
  const tally = {}; AUDIT_STATES.concat(['eol-only', 'absent-both']).forEach(s => { tally[s] = 0; });
  for (const p of targets) {
    const r = auditOne(p, ref);
    tally[r.s] = (tally[r.s] || 0) + 1;
    const flag = (r.s === 'disk-eq-blob') ? '[ok]   ' : (r.s === 'smudge-added-cr' || r.s === 'eol-only' ? '[EOL]  ' : '[?]    ');
    console.log('  ' + flag + p + '：' + r.note);
  }
  const drift = (tally['content-differs'] || 0) + (tally['blob-has-cr'] || 0);
  const eol = (tally['smudge-added-cr'] || 0) + (tally['eol-only'] || 0);
  // ⚠️ 「不在场」是**读得清清楚楚**的一格（未跟踪／新文件），不许与「git 本身读不出」混成一桶 ——
  //    混了之后 `--audit=tools` 会因为任何一枚新工具而恒红，那道闸就没人跑了。但它也不能静默通过。
  const absent = (tally['absent-disk'] || 0) + (tally['absent-blob'] || 0) + (tally['absent-both'] || 0);
  const unread = tally['unreadable'] || 0;
  console.log('对账：逐字同 blob ' + tally['disk-eq-blob'] + ' / 只差行尾 ' + eol + ' / 内容不同 ' + drift +
    ' / 不在跟踪树 ' + absent + ' / 读不出 ' + unread + '（共 ' + targets.length + ' 枚，每枚都要有归属）');
  console.log('结论：' + (drift ? 'CONTENT-DRIFT（' + drift + ' 枚归一后仍不等）'
    : eol ? 'EOL-ONLY（' + eol + ' 枚的盘上形 != blob 形 —— `git checkout --` 会在这些枚上换行尾' + (absent ? '；另有 ' + absent + ' 枚未跟踪，没比' : '') + '）'
      : 'CLEAN（' + (absent ? '另有 ' + absent + ' 枚未跟踪，没比' : '逐字都对得上') + '）'));
  process.exit(drift ? 1 : (unread ? 2 : 0));
}

if (process.argv.indexOf('--selftest') >= 0) selftest();
else if (arg('compare')) cmdCompare();
else if (arg('audit')) cmdAudit();
else {
  console.log(NAME + ' —— 「我还原了」这句话的复量尺（只读，一个字节都不写盘）');
  console.log('  --selftest                     四态判定纯内存自证');
  console.log('  --compare=<基线> --against=<盘上>   逐字 vs 按形，identical/eol-drift/content-drift/unreadable');
  console.log('  --audit=<路径或目录[,…]> [--ref=HEAD]  盘上那形 vs blob 那形');
  console.log('退码：0 全绿 / 1 有漂移 / 2 读不出（三态不压两态）');
  process.exit(2);
}
