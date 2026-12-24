#!/usr/bin/env node
/**
 * 把「医生真回话有多长」量成**三档分布 + 状态格** —— 队列 #311 的方法侧。
 *
 *   node tools/doctor-answer-dist.js                     默认量两台（现场台 + 用户日常那台 Edge）
 *   node tools/doctor-answer-dist.js --root=<路径>        换一台（profile 目录或 leveldb 目录都认）
 *   node tools/doctor-answer-dist.js --json               只交一行 JSON（给别的件吃）
 *   node tools/doctor-answer-dist.js --selftest           纯内存逐格对照，⛔ 不碰盘上任何档案
 *
 * 为什么要有它：#297/#311 要的是 `doctor said` 那一条里 `answerChars` 的**长度分布**，
 * 而取证方法从批次 486 起一直只有两只带会话号后缀的一次性 `.py`（`.workbuddy/sst*.py`）——
 * 下一轮想量就得重造轮子。本件把那套解码收成挂链的尺。
 *
 * ⚠️ 三条纪律：
 *   1. **只读**：一个字节都不写，也不启动浏览器、不翻那枚开关（花钱的是用户自己的 Key）。
 *   2. **只印数字**：瞄键白名单只放 `runtimeLogs` 与 `omitonePet*`；同一存储里躺着 API Key，
 *      取值超过 12 字的一律打成 `long(N)`，⛔ 印日志正文（`full` 那一枚）。
 *   3. **档位从源码读回**：`PET_BUBBLE_DOCTOR_MAX`／`DOCTOR_ASK_MAX_CHARS` 现读 `content.js`，
 *      读不到单列 `const-unreadable`，⛔ 兜一个默认数（§2 #23 同族）。
 *
 * 与 `tools/field-logs.js` 的分工：那一件读的是**活着的那台**（走 CDP 问 SW）；这一件读的是
 * **盘上那一份**（Edge 关着也量得到，而 #311 要的样本恰恰躺在用户日常那一台的档案里）。
 */
'use strict';
var fs = require('fs');
var path = require('path');

var EXT_ID_HINT = 'hdlemlcmfldkknipeccjhamkgomfgmhf';
var RING_KEY = 'runtimeLogs';
var SWITCH_PREFIX = 'omitonePet';
var BLOCK_MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
var LIMIT = 8 * 1024 * 1024;
var LOG_BLOCK = 32768;

// ── LevelDB 最小解码 ────────────────────────────────────────────
function varint(buf, i) {
  var r = 0, s = 0, b, guard = 0;
  for (;;) {
    if (i >= buf.length) throw new Error('varint ran off');
    b = buf[i++];
    r += (b & 0x7f) * Math.pow(2, s);
    if (!(b & 0x80)) return [r, i];
    s += 7;
    if (++guard > 9) throw new Error('varint too long');
  }
}

function snappyUncompress(src) {
  var hr = varint(src, 0), want = hr[0], pos = hr[1], o = 0, n = src.length;
  if (!(want >= 0) || want > LIMIT) throw new Error('implausible length ' + want);
  var out = Buffer.allocUnsafe(want), t, tt, ln, off, nb, k;
  while (o < want) {
    if (pos >= n) throw new Error('ran out');
    t = src[pos++];
    tt = t & 3;
    if (tt === 0) {
      ln = t >> 2;
      if (ln >= 60) {
        nb = ln - 59;
        if (pos + nb > n) throw new Error('len header ran off');
        ln = 0;
        for (k = 0; k < nb; k++) ln += src[pos + k] * Math.pow(2, 8 * k);
        pos += nb;
      }
      ln += 1;
      if (pos + ln > n) throw new Error('literal overrun');
      if (o + ln > want) throw new Error('literal past declared length');
      src.copy(out, o, pos, pos + ln);
      pos += ln; o += ln;
    } else {
      if (tt === 1) {
        if (pos + 1 > n) throw new Error('copy1 ran off');
        ln = ((t >> 2) & 7) + 4;
        off = ((t >> 5) << 8) | src[pos]; pos += 1;
      } else if (tt === 2) {
        if (pos + 2 > n) throw new Error('copy2 ran off');
        ln = (t >> 2) + 1;
        off = src[pos] | (src[pos + 1] << 8); pos += 2;
      } else {
        if (pos + 4 > n) throw new Error('copy4 ran off');
        ln = (t >> 2) + 1;
        off = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16)) + src[pos + 3] * 16777216; pos += 4;
      }
      if (!(off > 0) || off > o) throw new Error('bad back-offset');
      if (o + ln > want) throw new Error('copy past declared length');
      for (k = 0; k < ln; k++) out[o + k] = out[o + k - off];
      o += ln;
    }
  }
  return out.slice(0, want);
}

function parseBlock(buf) {
  if (buf.length < 8) throw new Error('tiny block');
  var num = buf.readUInt32LE(buf.length - 4);
  if (num <= 0 || num * 4 + 4 > buf.length) throw new Error('bad restart count ' + num);
  var region = buf.length - 4 - num * 4, restarts = {}, r;
  for (r = 0; r < num; r++) restarts[buf.readUInt32LE(buf.length - 4 - 4 * (r + 1))] = 1;
  var entries = [], i = 0, prev = Buffer.alloc(0), sh, nk, nv;
  while (i < region) {
    if (restarts[i]) prev = Buffer.alloc(0);
    sh = varint(buf, i); i = sh[1];
    nk = varint(buf, i); i = nk[1];
    nv = varint(buf, i); i = nv[1];
    if (sh[0] > prev.length || i + nk[0] + nv[0] > region) throw new Error('entry overrun');
    prev = Buffer.concat([prev.slice(0, sh[0]), buf.slice(i, i + nk[0])]);
    i += nk[0];
    entries.push([prev, buf.slice(i, i + nv[0])]);
    i += nv[0];
  }
  return entries;
}

function readBlockAt(buf, off, size) {
  if (!(off >= 0) || !(size > 0) || off + size >= buf.length) return null;
  var type = buf[off + size], body = buf.slice(off, off + size), out;
  if (type === 0) out = body;
  else if (type === 1) { try { out = snappyUncompress(body); } catch (e) { return null; } }
  else return null;
  try { return parseBlock(out); } catch (e) { return null; }
}

/** 一份 .sst/.ldb：页脚 → 索引 → 全部数据块（⛔ 逐字节暴力扫 —— 那是 486 慢到五分钟的原因） */
function sstEntries(buf) {
  var out = [];
  if (buf.length < 48) return out;
  var foot = buf.slice(buf.length - 48);
  if (!foot.slice(40, 48).equals(BLOCK_MAGIC)) return out;
  var mh = varint(foot, 0), ms = varint(foot, mh[1]);
  // ⚠️ 两枚句柄是**连着变长编码**在页脚开头的，不是各占 16 字节：真机 000005.ldb 的页脚前 9 字节
  //    `e0952908 ed9529d40f` 解出 metaindex=674528/8、index=674541/2004；若按固定槽位从第 20 字节读索引，读到的是 0/0，整份文件一枚键都解不出。
  var ih = varint(foot, ms[1]), is = varint(foot, ih[1]);
  var idx = readBlockAt(buf, ih[0], is[0]);
  // ⚠️ 索引块**自己**不算数据来源：它的键就是数据块末条用户键的形，推进去会把句柄当环值（486 的注释同一句）。
  if (idx) {
    idx.forEach(function (e) {
      try {
        var d = varint(e[1], 0), sz = varint(e[1], d[1]);
        var ents = readBlockAt(buf, d[0], sz[0]);
        if (ents) out.push(ents);
      } catch (err) { /* 单块解不出不牵连全表 */ }
    });
  }
  // metaindex／properties 也不算数据来源：那几枚键（`properties`／`filter.*`）会把「白名单外可打印键」灌成噪音，
  // 那一格只回答「解没解出用户键」，喂进去就废了。句柄照样要解对（上面的 ms[1]），否则索引读不到。
  return out;
}

// ── 记录抽取（.ldb 与 WAL 共用**同一只**抽取器，§2 #18）───────────
/** 从文本里按 `{"level":"` 起头做带字符串状态的花括号配对 → [{ok,rec}] */
function extractRecords(str) {
  var out = [], i = 0;
  for (;;) {
    var j = str.indexOf('{"level":"', i);
    if (j < 0) return out;
    var depth = 0, inStr = false, esc = false, k = j, end = -1, c;
    for (; k < str.length && k - j < LIMIT; k++) {
      c = str.charCodeAt(k);
      if (esc) { esc = false; continue; }
      if (c === 92) { if (inStr) esc = true; continue; }
      if (c === 34) { inStr = !inStr; continue; }
      if (inStr) continue;
      if (c === 123) depth++;
      else if (c === 125) { depth--; if (depth === 0) { end = k; break; } }
    }
    if (end < 0) { out.push({ ok: false }); return out; }
    try { out.push({ ok: true, rec: JSON.parse(str.slice(j, end + 1)) }); }
    catch (e) { out.push({ ok: false }); }
    i = end + 1;
  }
}

/** 两种编码各抽一遍：Chrome 的存储值有 UTF-8 也有 UTF-16LE，只试一种会把「解不出」读成「没发生」 */
function extractBoth(buf) {
  var a = extractRecords(buf.toString('latin1'));
  var b = buf.length >= 2 ? extractRecords(buf.toString('utf16le')) : [];
  var ok = a.concat(b).filter(function (r) { return r.ok; }).map(function (r) { return r.rec; });
  return { recs: ok, failed: (a.length ? a.filter(function (r) { return !r.ok; }).length : 0) +
    (b.length ? b.filter(function (r) { return !r.ok; }).length : 0) };
}

function num(v) {
  if (v === null || v === undefined || v === '' || v !== v) return null;
  var n = Number(v);
  return isFinite(n) ? n : null;   // ⚠️ 不许直接用 isFinite(x)：isFinite(null) 是**真**（null→0），会把「没有档」读成「档是 0」
}

function userKeyOf(keyBuf) {
  // 内部键 = user_key + 8 字节 (seq<<8|type)。⛔ 别按 0x01 切 —— 键名自己可能含 0x01（486 踩过）。
  if (keyBuf.length < 9) return null;
  return keyBuf.slice(0, keyBuf.length - 8).toString('utf8');
}

function internalTail(keyBuf) {
  if (keyBuf.length < 9) return null;
  var hi = keyBuf.readUInt32BE(keyBuf.length - 8), lo = keyBuf.readUInt32BE(keyBuf.length - 4);
  return { seq: Math.floor((hi * 4294967296 + lo) / 256), type: (hi & 0xff) };
}

function emptySt() { return { ringEntries: 0, switchHits: [], recs: [], unparsable: 0, sstOk: 0, sstSkip: 0, files: 0, otherKeys: 0 }; }

/** 吃一份文件字节 → 填 st（纯函数，夹具直接喂 Buffer，⛔ 为了自测往盘上写东西） */
function absorb(buf, st) {
  st.files++;
  var groups = sstEntries(buf);
  if (groups.length) st.sstOk++;
  else if (/\.ldb$/.test(st.last || '')) st.sstSkip++;
  groups.forEach(function (ents) {
    ents.forEach(function (e) {
      var uk = userKeyOf(e[0]);
      if (uk === RING_KEY) {
        st.ringEntries++;
        var r = extractBoth(e[1]);
        st.recs = st.recs.concat(r.recs);
        st.unparsable += (r.recs.length ? 0 : 1);
      } else if (uk && uk.indexOf(SWITCH_PREFIX) === 0) {
        st.switchHits.push([uk, e[1], internalTail(e[0])]);
      } else if (uk && /^[\x20-\x7e]+$/.test(uk)) {
        // 白名单外的可打印键：只数一枚，⛔ 键名与值都不印 —— 它只回答「页脚走通了但这台没放环」和「压根没解出键」这两格的区别
        st.otherKeys++;
      }
    });
  });
  // 一份文件只走**一条**路：页脚能走通就吃 .sst 那一份，走不通（WAL／页脚解不出）才按明文扫 ——
  // 两条都跑会把同一枚环值数两遍，`ringEntries` 与 `unparsable` 当场虚高（§2 #22 同族）。
  var raw = groups.length ? { recs: [], failed: 0 } : extractBoth(buf);
  st.recs = st.recs.concat(raw.recs);
  st.unparsable += raw.failed;
  return st;
}

function harvestDir(dir) {
  var st = emptySt(), names;
  try { names = fs.readdirSync(dir); } catch (e) { st.dirError = String(e.code || e.message); return st; }
  names.forEach(function (f) {
    if (!/\.(ldb|log)$/.test(f)) return;
    var buf;
    try { buf = fs.readFileSync(path.join(dir, f)); } catch (e) { st['readFail' + (st.readFail || 0)] = f; st.readFail = (st.readFail || 0) + 1; return; }
    st.last = f;
    absorb(buf, st);
  });
  st.dir = dir;
  return st;
}

function extDirsFor(root) {
  var direct = path.join(root, 'Default', 'Local Extension Settings'), cands = [];
  if (fs.existsSync(path.join(direct, EXT_ID_HINT))) cands.push(path.join(direct, EXT_ID_HINT));
  if (fs.existsSync(direct)) {
    try {
      fs.readdirSync(direct).forEach(function (d) {
        var p = path.join(direct, d);
        if (p !== cands[0] && fs.existsSync(path.join(p, 'CURRENT'))) cands.push(p);
      });
    } catch (e) { /* 读不到交给 harvest 那一格说 */ }
  }
  if (!cands.length && fs.existsSync(path.join(root, 'CURRENT'))) cands.push(root);
  return cands;
}

// ── 档位与判定 ──────────────────────────────────────────────────
function capsFromSource(src) {
  function grab(name) {
    var m = new RegExp(name + '\\s*=\\s*(\\d+)').exec(String(src || ''));
    return m ? Number(m[1]) : null;
  }
  return { bubble: grab('PET_BUBBLE_DOCTOR_MAX'), ask: grab('DOCTOR_ASK_MAX_CHARS') };
}

function dedupe(recs) {
  var seen = {}, out = [];
  recs.forEach(function (r) {
    var k = JSON.stringify(r);
    if (seen[k]) return;
    seen[k] = 1;
    out.push(r);
  });
  return out;
}

function msgOf(r) { return String((r && (r.message || r.msg)) || ''); }

/** 开关键的值比日志更硬：`switch-off` 那句要等医生逻辑跑到才留得下，键却一直在盘上。
 *  取 seq 最大的那一枚（同一份 LevelDB 里旧世代的值也解得出来，⛔ 拿第一条当现行）。 */
function doctorSwitch(st) {
  var best = null, bestSeq = -1, raw = null;
  (st.switchHits || []).forEach(function (h) {
    if (h[0] !== 'omitonePetDoctorOn') return;
    var seq = (h[2] && num(h[2].seq));      // internalTail 给的是 {seq,type} 对象，⛔ 直接 Number 它（NaN→0 会把所有值读成同一世代）
    seq = seq === null ? 0 : seq;          // 内部键尾解不出seq：当最旧的，不许冒充现行
    if (seq >= bestSeq) { bestSeq = seq; best = h[1]; }
  });
  if (!best) return { key: 'absent', raw: null };
  raw = best.toString('utf8').replace(/[^\x20-\x7e]/g, '').slice(0, 24);
  if (raw === '0' || raw === 'false') return { key: 'off', raw: raw };
  if (raw === '1' || raw === 'true') return { key: 'on', raw: raw };
  return { key: 'unreadable', raw: raw };   // ⛔ 读成「关着」—— 值形没见过就是不知道
}

function analyze(recs, caps, sw) {
  var uniq = dedupe(recs), said = [], quiet = {}, bad = 0, quietTotal = 0, times = [];
  uniq.forEach(function (r) {
    var m = msgOf(r), t = Number(r.time);
    if (isFinite(t) && t > 0) times.push(t);
    if (m.indexOf('doctor said') >= 0) {
      var meta = r.meta || {}, a = num(meta.answerChars), b = num(meta.bubbleChars), c = num(meta.bubbleCap);
      if (a === null) { bad++; return; }
      said.push({ a: a, b: b, c: c });
    } else if (m.indexOf('doctor quiet') >= 0) {
      var why = String((r.meta && r.meta.reason) || '(无 reason)');
      quiet[why] = (quiet[why] || 0) + 1;
      quietTotal++;
    }
  });
  var askN = num(caps.ask);
  var near = (askN !== null && askN > 0) ? Math.floor(askN * 3 / 4) : null;
  var buckets = { fits: 0, clipped: 0, hugsAsk: 0, unknownCap: 0 }, drops = [], chars = [];
  said.forEach(function (s) {
    var cap = (s.c !== null && s.c > 0) ? s.c : num(caps.bubble);
    chars.push(s.a);
    if (cap === null) buckets.unknownCap++;
    else if (s.a <= cap) buckets.fits++;
    if (s.b !== null && s.a > s.b) { buckets.clipped++; drops.push(s.a - s.b); }
    if (near !== null && s.a >= near) buckets.hugsAsk++;
  });
  chars.sort(function (x, y) { return x - y; });
  drops.sort(function (x, y) { return x - y; });
  function q(arr, p) { return arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : null; }
  times.sort(function (x, y) { return x - y; });
  var state, why;
  if (said.length) { state = 'has-samples'; }
  else if (quiet['switch-off']) { state = 'switch-off-proven'; why = 'log'; }
  else if (sw && sw.key === 'off') { state = 'switch-off-proven'; why = 'key'; }
  else if (sw && sw.key === 'unreadable') { state = 'key-unreadable'; }
  else if (quietTotal) { state = 'quiet-other-reasons'; }
  else if (sw && sw.key === 'on') { state = 'switch-on-but-silent'; }   // ⚠️ 开着却一句没说 —— 这一格才是要查的
  else { state = 'no-doctor-records'; }
  return {
    state: state, switchWhy: why || null, switchKey: sw ? sw.key : 'absent', switchRaw: sw ? sw.raw : null,
    records: uniq.length, said: said.length, badMeta: bad, buckets: buckets,
    nearRule: near === null ? null : '>=' + near + '（= 封顶 ' + caps.ask + ' 的 3/4）',
    minA: chars.length ? chars[0] : null, medA: q(chars, 0.5), maxA: chars.length ? chars[chars.length - 1] : null,
    medDrop: q(drops, 0.5), maxDrop: drops.length ? drops[drops.length - 1] : null,
    quiet: quiet, quietTotal: quietTotal, span: times.length ? [times[0], times[times.length - 1]] : null
  };
}

function iso(ms) {
  var d = new Date(ms);
  function p(n) { return (n < 10 ? '0' : '') + n; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function summarize(label, dir, st, caps) {
  var dsw = doctorSwitch(st), a = analyze(st.recs, caps, dsw), byKey = {};
  (st.switchHits || []).forEach(function (h) {
    (byKey[h[0]] = byKey[h[0]] || []).push(h[1].length > 12 ? 'long(' + h[1].length + ')' : h[1].toString('utf8').replace(/[^\x20-\x7e]/g, '.'));
  });
  return {
    label: label, dir: dir, state: st.dirError ? 'dir-unreadable' : a.state, dirError: st.dirError || null,
    switchKey: a.switchKey, switchWhy: a.switchWhy,
    ringEntries: st.ringEntries, sstOk: st.sstOk, sstSkip: st.sstSkip, files: st.files, readFail: st.readFail || 0,
    otherKeys: st.otherKeys,
    unparsable: st.unparsable, records: a.records, said: a.said, badMeta: a.badMeta,
    quietTotal: a.quietTotal, quiet: a.quiet, buckets: a.buckets, nearRule: a.nearRule,
    minA: a.minA, medA: a.medA, maxA: a.maxA, medDrop: a.medDrop, maxDrop: a.maxDrop,
    span: a.span ? [iso(a.span[0]), iso(a.span[1])] : null, caps: caps,
    switchKeys: Object.keys(byKey).length ? byKey : '未见'
  };
}

/** 只印数字与短取值；`full` 那一枚正文一个字的都不出 */
function printOne(r) {
  console.log('【' + r.label + '】' + r.dir);
  if (r.dirError) console.log('  目录读不出：' + r.dirError + ' —— ⛔ 这一格不许读成「这台没刷过课」，也不许读成「关着」');
  console.log('  来源：文件 ' + r.files + ' 份（读不到 ' + r.readFail + ' 份）／页脚走通 ' + r.sstOk + ' 份／.ldb 页脚解不出 ' + r.sstSkip +
    ' 份／环值取回 ' + r.ringEntries + ' 枚／白名单外可打印键 ' + r.otherKeys + ' 枚（⛔ 名字不落，只证「页脚走通了但环不在这几份里」≠「一个键都没解出」）／形状读不出 ' + r.unparsable + ' 枚');
  console.log('  去重后环记录 ' + r.records + ' 条' + (r.span ? '，时间跨度 ' + r.span[0] + ' → ' + r.span[1] : '，时间跨度读不出（环里没有数值型 time）'));
  console.log('  `doctor said` ' + r.said + ' 条（answerChars 读不出 ' + r.badMeta + ' 条）／`doctor quiet` ' + r.quietTotal + ' 条：' +
    (Object.keys(r.quiet).length ? Object.keys(r.quiet).map(function (k) { return k + '=' + r.quiet[k]; }).join('、') : '无'));
  console.log('  档位（现读 content.js）：医生档 ' + (r.caps.bubble === null ? '读不出' : r.caps.bubble) +
    '／回话封顶 ' + (r.caps.ask === null ? '读不出' : r.caps.ask));
  if (r.said) {
    console.log('  三档：≤医生档 ' + r.buckets.fits + '／真被咬（answerChars>bubbleChars）' + r.buckets.clipped +
      '／贴封顶 ' + r.buckets.hugsAsk + '（规则 ' + (r.nearRule || '封顶读不出，这一档不给') + '）；档读不出 ' + r.buckets.unknownCap +
      ' 条 —— ⚠️ 三档**可重叠**，不是互斥分箱');
    console.log('  answerChars：最小 ' + r.minA + '／中位 ' + r.medA + '／最大 ' + r.maxA + '；被咬掉：中位 ' + r.medDrop + '／最大 ' + r.maxDrop);
  } else {
    console.log('  三档不给：一条 `doctor said` 都没有 —— 那是「没有样本」，⛔ 不许写成「分布集中在某档」');
  }
  console.log('  开关键：' + (r.switchKeys === '未见' ? '这一份里没读到（⛔ 不等于关着 —— 看上面 quiet 那一行）' : JSON.stringify(r.switchKeys)));
  console.log('  开关那一枚键：' + r.switchKey + (r.switchKey === 'unreadable' ? '（值形没见过，⛔ 读成「关着」）' : '') +
    (r.state === 'switch-off-proven' ? ' —— 判「关着」的依据是' + (r.switchWhy === 'key' ? '键上的值（比日志更早可得）' : '日志里那句 `switch-off`') : '') +
    (r.state === 'switch-on-but-silent' ? ' —— ⚠️ 键明明开着却一条 `doctor said` 都没有，这一格是要查的，⛔ 混进「没取到」' : ''));
  console.log('  RESULT=' + r.state + ' records=' + r.records + ' said=' + r.said + ' quiet=' + r.quietTotal + ' switch=' + r.switchKey);
}

function main(argv) {
  argv = argv || process.argv;
  if (argv.indexOf('--selftest') >= 0) return selftest();
  var jsonOnly = argv.indexOf('--json') >= 0, roots = [];
  var src = '';
  try { src = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8'); } catch (e) { src = ''; }
  var caps = capsFromSource(src);
  argv.forEach(function (a) { if (a.indexOf('--root=') === 0) roots.push(a.slice(7)); });
  if (!roots.length) {
    roots = ['.workbuddy/real-edge-profile', (process.env.LOCALAPPDATA || '') + '/Microsoft/Edge/User Data']
      .filter(function (r) { try { return r && fs.existsSync(r); } catch (e) { return false; } });
  }
  var out = [];
  if (!roots.length) {
    console.log(jsonOnly ? JSON.stringify({ caps: caps, state: 'no-root', results: [] })
      : 'RESULT=no-root —— 一台的档案目录都不在（⛔ 这不代表两台都关着）');
    return 0;
  }
  roots.forEach(function (root) {
    var dirs = extDirsFor(root);
    if (!dirs.length) {
      if (!jsonOnly) console.log('【' + root + '】找不到 `Local Extension Settings` 那一层 —— 单独一格，不并入别的台');
      out.push({ label: root, dir: root, state: 'layout-unreadable' });
      return;
    }
    var printed = 0;
    dirs.forEach(function (d, i) {
      var st = harvestDir(d);
      if (!st.ringEntries && !st.switchHits.length && !st.recs.length && dirs.length > 1) return;  // 别家扩展：不报也不冒充"读不出"
      var r = summarize(path.basename(d).slice(0, 8) + (i ? '#' + (i + 1) : ''), d, st, caps);
      if (!jsonOnly) printOne(r);
      out.push(r);
      printed++;
    });
    if (!printed && !jsonOnly) console.log('【' + root + '】' + dirs.length + ' 枚扩展目录里没有一枚带我们家的键 —— 单独一格（装了别的扩展／这台没装），⛔ 读成「没刷过课」');
  });
  if (jsonOnly) console.log(JSON.stringify({ caps: caps, results: out }));
  return 0;
}

// ── 逐格对照（纯内存夹具，⛔ 起浏览器、⛔ 写盘）────────────────────
function selftest() {
  var cells = [], fails = 0;
  function cell(id, label, pass, detail) {
    cells.push({ id: id, label: label, pass: !!pass });
    console.log((pass ? '  ok   ' : '  NO   ') + id + '  ' + label + (detail ? ' —— ' + detail : ''));
    if (!pass) fails++;
  }
  // 夹具：把一个 [ [key,value] ] 编成一枚合法的 LevelDB 数据块（shared=0，单 restart）
  function buildBlock(entries) {
    var parts = [], pos = 0;
    entries.forEach(function (e) {
      var head = Buffer.concat([Buffer.from([0]), varintEnc(e[0].length), varintEnc(e[1].length)]);
      parts.push(head, e[0], e[1]);
      pos += head.length + e[0].length + e[1].length;
    });
    var body = Buffer.concat(parts), rc = Buffer.alloc(4);
    rc.writeUInt32LE(1, 0);
    return Buffer.concat([body, Buffer.alloc(4), rc]);   // 一枚 restart（偏移 0）+ 计数
  }
  function varintEnc(v) {
    var b = [];
    while (v >= 128) { b.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
    b.push(v);
    return Buffer.from(b);
  }
  function internalKey(name, seq) {
    // 内部键尾 = (seq<<8 | type) 的 8 字节大端 —— 真机就这一形；夹具要能排出新旧两枚，否则「取最新那枚值」那格是空尺
    var hi = Math.floor(seq / 16777216), lo = (seq % 16777216) * 256 + 1;
    var tail = Buffer.alloc(8);
    tail.writeUInt32BE(hi, 0);
    tail.writeUInt32BE(lo, 4);
    return Buffer.concat([Buffer.from(name, 'utf8'), tail]);
  }
  // 一份能自洽解出的 .sst：数据块 → 索引块（值 = BlockHandle）→ 页脚
  function buildSst(entries, compress) {
    var data = buildBlock(entries);
    var stored = data, type = 0;
    if (compress) { stored = snappyLiteral(data); type = 1; }
    var idx = buildBlock([[internalKey('runtimeLogs', 1), Buffer.concat([varintEnc(0), varintEnc(stored.length)])]]);
    var ihOff = stored.length + 1 + 5;       // 数据块 + type 字节 + 5 字节 trailer
    var foot = Buffer.alloc(48);
    // 页脚按**真机那一形**写：两枚句柄连着变长编码挤在开头，剩下填零，末尾 8 字节是 magic。
    // properties 块给一枚**非零**句柄 —— 否则页脚解错偏移也可能凑出 (0,0) 而这两格照样绿。
    var props = buildBlock([[Buffer.from('properties', 'utf8'), Buffer.concat([varintEnc(0), varintEnc(0)])]]);
    var mp = varintEnc(ihOff + idx.length + 1 + 5), mz = varintEnc(props.length);
    mp.copy(foot, 0);
    mz.copy(foot, mp.length);
    var oh = varintEnc(ihOff);
    oh.copy(foot, mp.length + mz.length);
    varintEnc(idx.length).copy(foot, mp.length + mz.length + oh.length);
    BLOCK_MAGIC.copy(foot, 40);
    return Buffer.concat([stored, Buffer.from([type]), crc5(), idx, Buffer.from([0]), crc5(),
      props, Buffer.from([0]), crc5(), foot]);
  }
  function crc5() { return Buffer.alloc(5); }
  /** 只用「字面量」编码造一枚合法的 snappy 流（⛔ 为夹具写压缩器）：
   *  真实那把（Chrome 的 C++ snappy）只发到 tag=62 —— 60/61/62 各带 1/2/3 字节小端的 (长度−1)，没有 4 字节那一档。 */
  function snappyLiteral(buf) {
    var n = buf.length, head, b;
    if (n >= 1 && n <= 60) head = Buffer.from([(n - 1) << 2]);
    else if (n < 256) head = Buffer.from([60 << 2, n - 1]);
    else if (n < 65536) { b = Buffer.alloc(2); b.writeUInt16LE(n - 1, 0); head = Buffer.concat([Buffer.from([61 << 2]), b]); }
    else { b = Buffer.alloc(3); b.writeUIntLE(n - 1, 0, 3); head = Buffer.concat([Buffer.from([62 << 2]), b]); }
    return Buffer.concat([varintEnc(n), head, buf]);
  }
  function rec(message, meta, time) { return JSON.stringify({ level: 'info', message: message, meta: meta, time: time }); }

  // ① varint 单字节／② 多字节
  var v1 = varint(Buffer.from([5]), 0);
  cell('varint-1', '① varint 单字节读得回', v1[0] === 5 && v1[1] === 1, v1[0] + '');
  var v2 = varint(Buffer.from([0x80, 0x01]), 0);
  cell('varint-2', '② varint 双字节进位对得上', v2[0] === 128 && v2[1] === 2, v2[0] + '');

  // ③ snappy 纯字面量
  var s3 = snappyUncompress(snappyLiteral(Buffer.from('abcdefghij')));
  cell('snappy-lit', '③ 字面量流解得回原文', s3.toString() === 'abcdefghij', s3.length + ' 字节');
  // ④ snappy 带回指复制（tt=1：长度 4~11、偏移贴在下一字节）—— 手工编一枚：'abcde' + 回指 1 复制 4 次
  var s4src = Buffer.from([9, ((5 - 1) << 2) & 0xff].concat('abcde'.split('').map(function (c) { return c.charCodeAt(0); }), [0x01, 0x01]));
  var s4 = null, s4err = '';
  try { s4 = snappyUncompress(s4src); } catch (e) { s4err = e.message; }
  cell('snappy-copy', '④ 回指复制那一支解得开（正文重复的那一族全靠它）', !!s4 && s4.length === 9 && s4.toString() === 'abcdeeeee', s4err || (s4 ? s4.toString() : 'null'));
  // ⑤ 长度不实 → 单独报错，⛔ 静默交空
  var s5 = 'pass', s5msg = '';
  try { snappyUncompress(Buffer.concat([varintEnc(999999999), Buffer.from([0])])); s5 = 'no-throw'; } catch (e) { s5msg = e.message; }
  cell('snappy-len', '⑤ 声称的长度离谱时要抛错（不是回一个空 Buffer）', s5 === 'pass', s5msg.slice(0, 40));

  // ⑥ parseBlock 两条 + 第二条共享前缀（buildBlock 只会写 shared=0，这一枚手工编）
  function strBytes(s) { var a = [], q = 0; for (; q < s.length; q++) a.push(s.charCodeAt(q)); return a; }
  var blk = Buffer.from([0, 2, 2].concat(strBytes('k1v1'), [1, 1, 2].concat(strBytes('2vv'), [0, 0, 0, 0, 1, 0, 0, 0])));
  var ents = parseBlock(blk);
  cell('block-two', '⑥ 带共享前缀的两条都能还原', ents.length === 2 && ents[1][0].toString() === 'k2' && ents[1][1].toString() === 'vv',
    ents.map(function (e) { return e[0].toString() + '=' + e[1].toString(); }).join(','));
  // ⑦ 坏 restart 数 → 拒，⛔ 交空表当「没有键」
  var b7 = Buffer.concat([Buffer.from('garbage'), (function () { var b = Buffer.alloc(4); b.writeUInt32LE(99, 0); return b; })()]);
  var b7r = 'no-throw';
  try { parseBlock(b7); } catch (e) { b7r = 'threw'; }
  cell('block-bad', '⑦ restart 数与块长对不上时要抛错', b7r === 'threw', b7r);

  // ⑧ 整条 .sst 链（未压）取回环值
  var ringJson = '[' + rec('doctor said', { code: 'stalled', answerChars: 96, bubbleChars: 78, bubbleCap: 78, full: 'SECRET-TEXT-勿外印' }, 1798000000000) + ']';
  var store = buildSst([[internalKey('runtimeLogs', 7), Buffer.from(ringJson, 'utf8')]], false);
  var st8 = absorb(store, emptySt());
  cell('sst-plain', '⑧ 页脚→索引→数据块走通，环值取得回', st8.ringEntries === 1 && st8.recs.length === 1 && st8.recs[0].meta.answerChars === 96,
    'entries=' + st8.ringEntries + ' recs=' + st8.recs.length);
  // ⑨ 同一枚块被 snappy 压过（用户日常那台正是这一形）
  var store9 = buildSst([[internalKey('runtimeLogs', 9), Buffer.from(ringJson, 'utf8')]], true);
  var st9 = absorb(store9, emptySt());
  cell('sst-snappy', '⑨ snappy 压过的数据块也解得开（486 那台的形状）', st9.ringEntries === 1 && st9.recs.length === 1,
    'entries=' + st9.ringEntries + ' recs=' + st9.recs.length);

  // ⑩ 白名单：非 `omitonePet*`／非 `runtimeLogs` 的键一律不进账（夹具里放一枚假凭证）
  var store10 = buildSst([
    [internalKey('runtimeLogs', 1), Buffer.from('[]', 'utf8')],
    [internalKey('apiKey', 2), Buffer.from('sk-FAKE-SECRET-DO-NOT-PRINT', 'utf8')],
    [internalKey('omitonePetDoctorOn', 3), Buffer.from('1', 'utf8')]
  ], false);
  var st10 = absorb(store10, emptySt());
  cell('whitelist', '⑩ 只放白名单：假凭证那枚既不进环也不进开关账，只在计数里留一笔', st10.switchHits.length === 1 && st10.switchHits[0][0] === 'omitonePetDoctorOn' && st10.otherKeys === 1,
    st10.switchHits.map(function (h) { return h[0]; }).join(',') || '无');

  // ⑪ ⛔ 正文外泄：打印面只许出现数字
  var caps = { bubble: 78, ask: 280 };
  var out11 = [];
  var old = console.log; console.log = function (x) { out11.push(String(x)); };
  try { printOne(summarize('t', 't', st9, caps)); } finally { console.log = old; }
  var joined = out11.join('\n');
  cell('no-body', '⑪ 打印面一个字的正文都不出（夹具那句 `full` 不在里面）', joined.indexOf('SECRET-TEXT') < 0 && joined.indexOf('RESULT=has-samples') >= 0,
    '印了 ' + out11.length + ' 行');

  // ⑫ 三档分桶 + 可重叠
  var recs12 = [
    JSON.parse(rec('doctor said', { answerChars: 40, bubbleChars: 40, bubbleCap: 78 }, 1)),
    JSON.parse(rec('doctor said', { answerChars: 120, bubbleChars: 78, bubbleCap: 78 }, 1)),
    JSON.parse(rec('doctor said', { answerChars: 262, bubbleChars: 78, bubbleCap: 78 }, 1))
  ];
  var a12 = analyze(recs12, caps);
  cell('buckets-three', '⑫ ≤档／真被咬／贴封顶各数得到，且重叠那一条同时进两档',
    a12.buckets.fits === 1 && a12.buckets.clipped === 2 && a12.buckets.hugsAsk === 1,
    JSON.stringify(a12.buckets) + ' 规则=' + a12.nearRule);

  // ⑬ 档位读不回时单列，⛔ 兜默认数（记录自己带 bubbleCap 时优先用它 —— 那是当场那一份）
  var recs13 = [
    JSON.parse(rec('doctor said', { answerChars: 40, bubbleChars: 40 }, 1)),
    JSON.parse(rec('doctor said', { answerChars: 120, bubbleChars: 78 }, 1))
  ];
  var a13 = analyze(recs13, { bubble: null, ask: null });
  cell('caps-unreadable', '⑬ 记录不带档且源码读不到：unknownCap 单独占一格、贴封顶不给',
    a13.buckets.unknownCap === 2 && a13.nearRule === null && a13.buckets.fits === 0, JSON.stringify(a13.buckets));
  var a13b = analyze(recs12, caps);
  cell('caps-record-first', '⑬b 记录自带的 bubbleCap 优先于源码那枚（改档不会把历史样本重算）',
    a13b.buckets.unknownCap === 0 && a13b.buckets.fits === 1, JSON.stringify(a13b.buckets));
  var c13 = capsFromSource('const A = 1;\nconst PET_BUBBLE_DOCTOR_MAX = 78;   // x\nconst DOCTOR_ASK_MAX_CHARS = 280;');
  cell('caps-from-src', '⑬b 档位确实是从源码那两行读回来的（不是手抄）', c13.bubble === 78 && c13.ask === 280, JSON.stringify(c13));

  // ⑭ 状态机逐格
  var s14 = {};
  s14['has-samples'] = analyze([JSON.parse(rec('doctor said', { answerChars: 10, bubbleChars: 10 }, 1))], caps).state;
  s14['switch-off-proven'] = analyze([JSON.parse(rec('doctor quiet', { reason: 'switch-off', quietNo: 1 }, 1))], caps).state;
  s14['quiet-other-reasons'] = analyze([JSON.parse(rec('doctor quiet', { reason: 'cooldown', quietNo: 1 }, 1))], caps).state;
  s14['no-doctor-records'] = analyze([JSON.parse(rec('tick', {}, 1))], caps).state;
  cell('state-machine', '⑭ 四格各落各的：有样本／量到关着／别的原因没开口／从没触发过体检',
    s14['has-samples'] === 'has-samples' && s14['switch-off-proven'] === 'switch-off-proven' &&
    s14['quiet-other-reasons'] === 'quiet-other-reasons' && s14['no-doctor-records'] === 'no-doctor-records',
    JSON.stringify(s14));

  // ⑭b 开关那一枚键自己也要能定案：日志还没说得出口时（键比日志早），别一路塌进「没取到」
  function stWith(pairs) {
    var s = emptySt();
    pairs.forEach(function (p) { s.switchHits.push(['omitonePetDoctorOn', Buffer.from(p[0], 'utf8'), internalTail(Buffer.concat([Buffer.from('x', 'utf8'), (function () {
      var t = Buffer.alloc(8); t.writeUInt32BE(Math.floor(p[1] / 16777216), 0); t.writeUInt32BE((p[1] % 16777216) * 256 + 1, 4); return t;
    })()]))]); });
    return s;
  }
  var r14b = summarize('t', 'd', stWith([['0', 3]]), caps);
  cell('switch-key-off', '⑭b 没有一条日志、只有键上写着 0 ⇒ 也算 switch-off-proven（依据记 key）',
    r14b.state === 'switch-off-proven' && r14b.switchWhy === 'key' && r14b.switchKey === 'off', r14b.state + '/' + r14b.switchWhy);
  var r14c = summarize('t', 'd', stWith([['1', 3]]), caps);
  cell('switch-on-silent', '⑭c 键开着却一句没说 ⇒ 单列 switch-on-but-silent，⛔ 混进「没取到」',
    r14c.state === 'switch-on-but-silent', r14c.state);
  var r14d = summarize('t', 'd', stWith([['{"v":"???"}', 3]]), caps);
  cell('switch-key-unreadable', '⑭d 键值形没见过 ⇒ key-unreadable，⛔ 读成关着也⛔ 读成开着',
    r14d.state === 'key-unreadable' && r14d.switchKey === 'unreadable', r14d.state + ' raw=' + r14d.switchRaw);
  // ⑭e 同一枚键在多份历史块里各存一遍：取 seq 最大那枚，⛔ 取第一条（旧世代能把「开」冒充成现行）
  var r14e = summarize('t', 'd', stWith([['1', 7], ['0', 9], ['1', 3]]), caps);
  cell('switch-key-latest', '⑭e 键值按 seq 取最新那枚（旧世代的 1 不许冒充现行）',
    r14e.switchKey === 'off' && r14e.state === 'switch-off-proven', r14e.switchKey + '/' + r14e.state);

  // ⑮ 目录读不到那一格（⛔ 塌进 no-doctor-records）
  var st15 = harvestDir(path.join('.workbuddy', '这一台不存在-' + process.pid));
  var r15 = summarize('missing', 'x', st15, caps);
  cell('dir-unreadable', '⑮ 目录量不到时给 dir-unreadable，不冒充「这台没说过话」', r15.state === 'dir-unreadable' && !!r15.dirError, String(r15.dirError));

  // ⑯ 去重：同一条记录在三份历史快照里重复出现只数一次
  var dup = [JSON.parse(rec('doctor said', { answerChars: 50, bubbleChars: 50 }, 1))];
  var a16 = analyze(dup.concat(dup, dup), caps);
  cell('dedupe', '⑯ 环快照多份重复：计数按去重后（否则同一发回话会被数成三档）', a16.records === 1 && a16.said === 1, 'records=' + a16.records);

  // ⑰ WAL／未压块里的原文与 .ldb 解出来的走同一只抽取器
  var raw17 = Buffer.from('padding' + rec('doctor quiet', { reason: 'switch-off', quietNo: 1 }, 1798000000000) + 'tail', 'latin1');
  var st17 = absorb(raw17, emptySt());
  cell('wal-plain', '⑰ WAL 那种明文也能抽（同一只抽取器，⛔ 两份口径）', st17.recs.length === 1 && msgOf(st17.recs[0]) === 'doctor quiet', 'recs=' + st17.recs.length);

  // ⑱ 正文里带花括号不许把配对带跑
  var tricky = Buffer.from('[' + JSON.stringify({ level: 'info', message: 'doctor said', meta: { answerChars: 30, bubbleChars: 30, full: '这里有个 } 和 { 还有 \\" 引号' }, time: 5 }) + ']', 'utf8');
  var st18 = absorb(tricky, emptySt());
  cell('brace-in-string', '⑱ `full` 里的花括号/转义引号不破坏配对（否则分布会静默少一条）', st18.recs.length === 1 && st18.recs[0].meta.answerChars === 30, 'recs=' + st18.recs.length);

  // ⑲ UTF-16LE 那一形
  var u19 = Buffer.from('[' + rec('doctor said', { answerChars: 44, bubbleChars: 44 }, 6) + ']', 'utf16le');
  var st19 = absorb(u19, emptySt());
  cell('utf16', '⑲ 值以 UTF-16LE 躺着时也抽得到（只试一种编码会把"解不出"读成"没发生"）', st19.recs.length === 1, 'recs=' + st19.recs.length);

  // ⑳ 形状读不出那一格：有环值但一条都抽不出
  var st20 = buildSst([[internalKey('runtimeLogs', 1), Buffer.from('{"level":"broken', 'utf8')]], false);
  var s20 = absorb(st20, emptySt());
  cell('shape-unreadable', '⑳ 环值取得到而形状解不出：unparsable 记一笔，⛔ 读成 0 条', s20.ringEntries === 1 && s20.unparsable >= 1 && s20.recs.length === 0,
    'entries=' + s20.ringEntries + ' unparsable=' + s20.unparsable);

  // ㉑ 开关那一本账只印长度不印内容：键值里躺的可能正是用户写的东西（⛔ 连非 ASCII 打点那种"看着像遮"也不算遮）
  var st21 = absorb(buildSst([
    [internalKey('runtimeLogs', 1), Buffer.from('[]', 'utf8')],
    [internalKey('omitonePetChatTail', 2), Buffer.from('sk-FAKE-CHAT-TAIL-DO-NOT-PRINT', 'utf8')]
  ], false), emptySt());
  var j21 = JSON.stringify(summarize('t', 'd', st21, caps).switchKeys);
  cell('mask-long', '㉑ 长值只印 `long(N)`，内容一个字的都不出', j21.indexOf('long(') >= 0 && j21.indexOf('FAKE') < 0 && j21.indexOf('.') < 0, j21);

  console.log('自证共 ' + cells.length + ' 格' + (fails ? '，红 ' + fails + ' 格' : '全部通过'));
  return fails ? 1 : 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv); }
  catch (e) { console.log('FATAL ' + (e && e.message)); process.exitCode = 2; }
}

module.exports = {
  varint: varint, snappyUncompress: snappyUncompress, parseBlock: parseBlock, readBlockAt: readBlockAt,
  sstEntries: sstEntries, extractRecords: extractRecords, extractBoth: extractBoth, userKeyOf: userKeyOf,
  internalTail: internalTail, absorb: absorb, harvestDir: harvestDir, extDirsFor: extDirsFor,
  num: num, capsFromSource: capsFromSource, dedupe: dedupe, analyze: analyze, summarize: summarize,
  printOne: printOne, msgOf: msgOf, selftest: selftest, main: main
};
