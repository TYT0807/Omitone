#!/usr/bin/env node
'use strict';
// Execute the actual classic worker with browser-owned sender/tab state, no FileReader or network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sourceFp = require('./source-fingerprint.js'); // 批次 354（队列 #153）：计数账的源码身份真源，名单不许另写一份
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
let passed = 0;
function check(name, condition) { assert.ok(condition, name); passed++; console.log('PASS ' + name); }
const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function harness(transformWorker, seed) {
  // `forceLearn` 与 `playbackRate` 是**已经退役、正典里不再登记**的键，这里故意留着当"老用户那台机器"：
  // 下面「concurrent patches all accepted」只有在**存储里有不认识的键、正常补丁照样落盘**时才成立。
  // 删掉这两格里的一格，那一条断言就退化成"什么都没测"（`validatePatch` 认不出任何一个键
  // 会顶回**整张补丁** —— 批次 34 的症状是"所有开关都存不住"，不是"这一根滑条坏了"）。
  const local = { config: { apiType: 'openai', apiUrl: 'https://api.test', apiKey: 'secret-key', model: 'text-model',
    captchaModel: 'vision-model', enableCaptcha: true, muted: false, forceLearn: true, playbackRate: 2 } };
  if (seed && seed.local) Object.assign(local, copy(seed.local));
  const session = {};
  const tabs = new Map([[1, { id: 1, active: true, url: 'https://mooc1.chaoxing.com/course' }],
    [2, { id: 2, active: true, url: 'https://captcha.test/check?token=1' }]]);
  const alarmCalls = [];
  const reloadCalls = [];
  let alarmListener = null;
  let pingResponder = null;
  let listener, updated, removed, created, fetchImpl = () => { throw new Error('unexpected fetch'); };
  const calls = [];
  function area(store) {
    return {
      get(key, cb) { queueMicrotask(() => cb({ [key]: copy(store[key]) })); },
      set(values, cb) { queueMicrotask(() => { Object.assign(store, copy(values)); cb(); }); },
      remove(key, cb) { queueMicrotask(() => { delete store[key]; cb(); }); }
    };
  }
  const chrome = {
    runtime: { id: 'test-extension', getURL: value => 'chrome-extension://test-extension/' + value,
      onMessage: { addListener: fn => { listener = fn; } } },
    storage: { local: area(local), session: area(session) },
    alarms: {
      create(name, info) { alarmCalls.push({ name, info }); },
      clear(name, cb) { alarmCalls.push({ name, clear: true }); if (cb) queueMicrotask(cb); },
      onAlarm: { addListener: fn => { alarmListener = fn; } }
    },
    tabs: { get(id, cb) { queueMicrotask(() => cb(copy(tabs.get(id)))); },
      sendMessage(id, message, cb) {
        queueMicrotask(() => {
          if (typeof pingResponder !== 'function') return;
          const answer = pingResponder(id, message);
          if (answer !== undefined) cb(answer);
        });
      },
      reload(id, props, cb) { reloadCalls.push({ id, props }); if (cb) queueMicrotask(cb); },
      onCreated: { addListener: fn => { created = fn; } },
      onUpdated: { addListener: fn => { updated = fn; } }, onRemoved: { addListener: fn => { removed = fn; } } }
  };
  const context = vm.createContext({ chrome, console, URL, Promise, AbortController, Uint8Array, TextDecoder,
    setTimeout, clearTimeout, btoa: value => Buffer.from(value, 'binary').toString('base64'),
    fetch: (url, options) => { calls.push({ url, options }); return fetchImpl(url, options); } });
  context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file }));
  let worker = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
  if (transformWorker) worker = transformWorker(worker);
  vm.runInContext(worker, context, { filename: 'background.js' });
  return { local, session, tabs, context, calls, alarmCalls, reloadCalls,
    fetch(fn) { fetchImpl = fn; }, update(id, url) { tabs.get(id).url = url; updated(id, { url }); },
    remove(id) { tabs.delete(id); removed(id); },
    setPingResponder(fn) { pingResponder = fn; },
    triggerAlarm(name) { if (alarmListener) alarmListener({ name: name || 'omitone:quiz-submit-watch' }); },
    send(type, sender, payload) { return new Promise(resolve => listener({ type, payload }, sender, value => resolve(copy(value)))); } };
}
const popup = { id: 'test-extension', url: 'chrome-extension://test-extension/popup/popup.html', frameId: 0 };
const sender = (id, url, frameId = 0) => ({ id: 'test-extension', tab: { id, url: 'https://forged-tab-cache.test' }, frameId, url });
const study = sender(1, 'https://mooc1.chaoxing.com/course');
const captcha = sender(2, 'https://captcha.test/check?token=1');
function response({ status = 200, mime = 'image/png', data = [1, 2, 3], url = 'https://images.test/a.png', length, hang = false, chunks } = {}) {
  return { ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Not Found', url,
    headers: { get(name) { return name.toLowerCase() === 'content-type' ? mime : length == null ? null : String(length); } },
    body: { getReader() { let index = 0; const pieces = chunks || [Uint8Array.from(data)];
      return { read() { if (hang) return new Promise(() => {}); return Promise.resolve(index < pieces.length ? { value: pieces[index++], done: false } : { done: true }); }, cancel() { return Promise.resolve(); } }; } } };
}
async function main() {
  const h = harness();
  const p = h.context.OmitonePolicy;
  for (const url of ['https://chaoxing.com/', 'http://mooc1.chaoxing.com/a', 'https://a.b.chaoxing.com:443/']) check('accept exact Chaoxing host ' + url, p.isChaoxingUrl(url));
  for (const url of ['https://evilchaoxing.com/', 'https://chaoxing.com.evil.test/', 'https://chaoxing.com@evil.test/', 'javascript:chaoxing.com', 'file://chaoxing.com/', 'https://chaoxing.com./']) check('reject deceptive host ' + url, !p.isChaoxingUrl(url));
  const publicConfig = p.publicConfig(Object.assign({}, h.local.config, { apiConnectionError: 'secret-key', unknown: 'secret', systemPrompt: 'private', muted: true }), 'study');
  check('public projection has runtime and key-presence only', publicConfig.muted === true && publicConfig.hasApiKey === true && !JSON.stringify(publicConfig).includes('secret') && publicConfig.apiType === undefined && publicConfig.model === undefined && publicConfig.systemPrompt === undefined);
  check('captcha projection is minimal', JSON.stringify(Object.keys(p.publicConfig(h.local.config, 'captcha')).sort()) === '["enableCaptcha","hasApiKey"]');
  check('projection remains safe and idempotent', p.publicConfig(p.publicConfig(h.local.config, 'captcha'), 'captcha').hasApiKey === true);
  // 2026-11-12 同学机器：弹窗每次保存都带上 `slowMachineMode`，而策略里没登记这个键。
  // `validatePatch` 是**整张补丁**一起判的，于是症状不是"这一个开关坏了"，
  // 而是"点任何一个开关都存不住"。下面四条把这一族钉死：
  //   ① 界面真会发的三个值都要收；② 发别的形状必须单独拒（不许悄悄存进非法值）；
  //   ③ 拒的时候要报出**是哪个键**（弹窗那句人话靠它）；④ 存住之后要真能投影到页面。
  check('慢机开关的三个界面值都收（auto / on / off）',
    ['auto', 'on', 'off'].every(value => p.validatePatch({ slowMachineMode: value }, 'popup').success === true));
  check('慢机开关收到没登记的形状单独拒绝',
    p.validatePatch({ slowMachineMode: 'yes' }, 'popup').success === false &&
    p.validatePatch({ slowMachineMode: true }, 'popup').success === false);
  check('整张补丁被拒时点名是哪个键（弹窗「值不合法」那句话的真源）',
    (() => { const r = p.validatePatch({ muted: true, slowMachineMode: 'yes' }, 'popup'); return r.success === false && r.code === 'invalid_patch' && r.field === 'slowMachineMode'; })());
  check('慢机开关会投影到学习页（存得住 ≠ 生效，页面读得到才叫生效）',
    p.publicConfig({ slowMachineMode: 'on' }, 'study').slowMachineMode === 'on');
  check('stable fingerprint disregards object ordering', p.configFingerprint({ apiType: 'openai', model: 'm' }) === p.configFingerprint({ model: 'm', apiType: 'openai' }));
  check('fingerprint normalizes absent fields to empty strings', p.configFingerprint({}) === p.configFingerprint({ captchaModel: '', visionModel: '', systemPrompt: '' }));
  check('runtime status and toggles do not stale API fingerprint', p.configFingerprint(h.local.config) === p.configFingerprint({ ...h.local.config, muted: true, apiConnectionFailed: true, apiConnectionError: 'offline' }));
  for (const field of ['apiType', 'apiUrl', 'apiKey', 'model', 'captchaModel', 'visionModel', 'thinkingLevel']) check('fingerprint detects ' + field, p.configFingerprint(h.local.config) !== p.configFingerprint(Object.assign({}, h.local.config, { [field]: 'changed' })));
  check('study scope uses live tab not sender.tab URL', (await h.send('get_page_scope', study)).scope === 'study');
  check('ungranted captcha has no scope', (await h.send('get_page_scope', captcha)).scope === 'none');
  for (const invalid of [{ ...study, id: 'other-extension' }, { ...study, frameId: 7 }, { ...study, url: 'https://evil.test' }, {},
    { ...popup, frameId: 3 }, { ...popup, url: popup.url + '.evil' },
    { ...popup, url: 'chrome-extension://other-extension/popup/popup.html' }]) {
    check('reject spoofed/untrusted API sender', !(await h.send('api_fetch', invalid, { url: 'https://api.test' })).success);
  }
  // 2026-11-12 同学机器：设置面板从图标点开、从侧边栏点开，**全部**报「没认出这是设置弹窗」，
  // 而作者这台机器同一个包正常。日志里一条弹窗侧记录都没有（写日志也走同一道闸），
  // 于是把"弹窗的 sender 长什么样"当成了身份证据的两条判据全部露了馅：
  //   · `sender.tab` 在有的浏览器里指的是**当前活动标签页**（本扩展握着 activeTab），
  //     指向的是学习通网页 —— 旧判据要求它必须像扩展页，于是把自家弹窗判成外站；
  //   · 有的版本给弹窗压根不带 `frameId`，`undefined !== 0` 就是"拒"。
  // 这三条钉住：形状怎么变都认，而 URL 对不上、别的扩展、非 0 帧号仍然拒（上面那组）。
  check('弹窗的 sender 挂着活动标签页（activeTab 形状）仍算自家 UI',
    (await h.send('get_config', { ...popup, tab: { id: 1, url: 'https://mooc1.chaoxing.com/course' } })).success === true);
  check('弹窗在标签页/侧边栏里打开、tab.url 看不见时也算自家 UI',
    (await h.send('get_config', { ...popup, tab: { id: 9 } })).success === true);
  check('弹窗的 sender 不带 frameId 时也算自家 UI（部分浏览器版本没这个字段）',
    (await h.send('get_config', { id: popup.id, url: popup.url })).success === true);
  check('弹窗地址带 #锚点 或查询串仍是同一页',
    (await h.send('get_config', { ...popup, url: popup.url + '#api' })).success === true &&
    (await h.send('get_config', { ...popup, url: popup.url + '?ui=fancy' })).success === true);
  // 认不出来时要说清缺哪一样（界面只留一句人话，这串进日志给用户复制求助）
  const denyFrame = await h.send('get_config', { ...popup, frameId: 4 });
  const denyWeb = await h.send('get_config', { ...study, url: 'https://evil.test/x' });
  check('拒绝理由点名缺的是哪一样，且不把配置漏出去',
    denyFrame.code === 'forbidden_sender' && /^popup-deny:frame:4$/.test(String(denyFrame.error)) &&
    denyWeb.code === 'forbidden_sender' && /^page-deny:/.test(String(denyWeb.error)) &&
    !JSON.stringify(denyFrame).includes('secret') && !JSON.stringify(denyWeb).includes('secret'));
  check('no forbidden sender reached network', h.calls.length === 0);
  check('ping reveals no config', !JSON.stringify(await h.send('ping', {})).includes('secret'));
  check('content cannot grant captcha', !(await h.send('grant_captcha', study, { tabId: 2, url: captcha.url })).success);
  // `popup.html?xxx` 仍是我们自己的页面（沉浸式窗口就是 ?play=1），受信任；
  // 但**别的扩展页面**不行。
  check('other extension page cannot grant captcha', !(await h.send('grant_captcha',
    { ...popup, url: 'chrome-extension://test-extension/other.html' }, { tabId: 2, url: captcha.url })).success);
  h.tabs.get(2).active = false;
  check('inactive tab cannot be granted', !(await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url })).success);
  h.tabs.get(2).active = true;
  check('grant rejects mismatched exact href', !(await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url + '#x' })).success);
  check('popup grants exact active tab for ten minutes', (await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url })).expiresAt > Date.now() + 590000);
  check('exact grant authorizes captcha', (await h.send('get_page_scope', captcha)).scope === 'captcha');
  check('captcha config contains no credentials', !(await h.send('get_config', captcha)).config.apiKey);
  check('captcha cannot arbitrary api fetch', !(await h.send('api_fetch', captcha, { url: 'https://evil.test' })).success);
  check('captcha cannot patch config', !(await h.send('config_patch', captcha, { patch: { apiConnectionFailed: true } })).success);
  check('grant does not authorize another tab', (await h.send('get_page_scope', sender(1, captcha.url))).scope === 'none');
  h.session['omitoneCaptchaGrant:2'].expiresAt = Date.now() - 1;
  check('expired grant denied', (await h.send('get_page_scope', captcha)).scope === 'none');
  await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url });
  h.update(2, captcha.url + '#navigation');
  check('URL update revokes grant', (await h.send('get_page_scope', sender(2, captcha.url + '#navigation'))).scope === 'none');
  h.update(2, captcha.url);
  await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url });
  check('content cannot revoke grant', !(await h.send('revoke_captcha', captcha, { tabId: 2, url: captcha.url })).success);
  check('popup revoke succeeds', (await h.send('revoke_captcha', popup, { tabId: 2, url: captcha.url })).success);
  check('revoked grant denied', (await h.send('get_page_scope', captcha)).scope === 'none');
  await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url });
  h.remove(2);
  check('removed tab loses authorization', (await h.send('get_page_scope', captcha)).scope === 'none');
  h.tabs.set(2, { id: 2, active: true, url: captcha.url });
  check('reused tab id does not recover old grant', (await h.send('get_page_scope', captcha)).scope === 'none');
  const patches = await Promise.all([h.send('config_patch', popup, { patch: { muted: true } }),
    h.send('config_patch', study, { patch: { apiConnectionFailed: true, apiConnectionError: 'offline' } }),
    h.send('config_patch', popup, { patch: { playbackRateCap: 2 } })]);
  check('concurrent patches all accepted', patches.every(x => x.success));
  check('concurrent patches preserve newest fields', h.local.config.muted && h.local.config.apiConnectionFailed && h.local.config.playbackRateCap === 2 && h.local.config.apiKey === 'secret-key');
  check('patch removes obsolete forceLearn', !('forceLearn' in h.local.config));
  check('patch removes retired playbackRate', !('playbackRate' in h.local.config));
  const fingerprint = p.configFingerprint(h.local.config);
  await h.send('config_patch', popup, { patch: { model: 'new-model' } });
  check('stale status update rejected without overwriting config', (await h.send('config_patch', study, { patch: { apiConnectionFailed: false }, expectedFingerprint: fingerprint })).code === 'stale_config' && h.local.config.apiConnectionFailed);
  check('fresh status patch accepted', (await h.send('config_patch', study, { patch: { apiConnectionFailed: false }, expectedFingerprint: p.configFingerprint(h.local.config) })).success);
  check('clearing API failure removes old error', !('apiConnectionError' in h.local.config));
  for (const patch of [{ playbackRateCap: 0 }, { playbackRate: 2 }, { muted: 'yes' }, { apiUrl: 'file:///private' }, { apiType: 'unknown' }, { thinkingLevel: 'max' }, { extraField: true }, { forceLearn: true }, { taskGiveUpAttempts: 0.5 }, { apiKey: 'key\r\nheader' }]) check('invalid popup patch rejected ' + JSON.stringify(patch), !(await h.send('config_patch', popup, { patch })).success);
  check('study cannot modify model', (await h.send('config_patch', study, { patch: { model: 'stolen' } })).code === 'forbidden_patch');
  check('storage_set rejects all but boolean running flag', !(await h.send('storage_set', study, { config: {} })).success && !(await h.send('storage_set', study, { xxtRunning: 1 })).success);
  check('storage_set accepts running flag for study', (await h.send('storage_set', study, { xxtRunning: true })).success && h.local.xxtRunning === true);
  for (const url of ['file:///a', 'data:image/png;base64,AQID', 'javascript:1']) check('image rejects non-http protocol ' + url, !(await h.send('fetch_image_dataurl', study, { url })).success);
  h.fetch(() => Promise.resolve(response()));
  let image = await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' });
  check('image 200 becomes data URL without FileReader', image.success && image.dataUrl === 'data:image/png;base64,AQID' && h.context.FileReader === undefined);
  h.fetch(() => Promise.resolve(response({ status: 404 })));
  image = await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' });
  check('image 404 preserves failure and status', image.success === false && image.status === 404 && !image.dataUrl);
  for (const mime of ['image/svg+xml', 'text/html', '', 'application/octet-stream']) {
    h.fetch(() => Promise.resolve(response({ mime })));
    check('image MIME rejected ' + mime, !(await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' })).success);
  }
  h.fetch(() => Promise.resolve(response({ length: 2097153 })));
  check('Content-Length blocks oversized body', !(await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' })).success);
  h.fetch(() => Promise.resolve(response({ chunks: [new Uint8Array(1500000), new Uint8Array(600000)] })));
  check('stream size limit blocks misleading/missing length', !(await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' })).success);
  h.fetch(() => Promise.resolve(response({ hang: true })));
  image = await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png', timeoutMs: 15 });
  check('image body timeout settles and aborts', image.code === 'timeout' && image.status === 200 && h.calls.at(-1).options.signal.aborted);
  h.fetch(() => new Promise(() => {}));
  check('image headers timeout settles and aborts', (await h.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png', timeoutMs: 15 })).code === 'timeout' && h.calls.at(-1).options.signal.aborted);
  await h.send('grant_captcha', popup, { tabId: 2, url: captcha.url });
  let count = h.calls.length;
  check('captcha images reject foreign origin before fetch', !(await h.send('fetch_image_dataurl', captcha, { url: 'https://evil.test/a.png' })).success && h.calls.length === count);
  h.fetch(() => Promise.resolve(response({ url: 'https://evil.test/redirect.png' })));
  check('captcha image rejects external final response URL', !(await h.send('fetch_image_dataurl', captcha, { url: 'https://captcha.test/a.png' })).success);
  h.fetch(() => Promise.resolve(response({ url: 'https://captcha.test/a.png' })));
  check('captcha image allows same-origin raster', (await h.send('fetch_image_dataurl', captcha, { url: 'https://captcha.test/a.png' })).success);
  check('captcha redirect request fails closed', h.calls.at(-1).options.redirect === 'error');
  count = h.calls.length;
  check('captcha request rejects injected endpoint/header', !(await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID', url: 'https://evil.test', headers: {} })).success && h.calls.length === count);
  for (const image of ['data:image/svg+xml;base64,AQID', 'data:image/png;base64,!', 'https://captcha.test/a.png']) check('invalid OCR image rejected', !(await h.send('captcha_request', captcha, { image })).success);
  for (const apiType of ['openai', 'claude', 'gemini']) {
    Object.assign(h.local.config, { apiType, apiUrl: 'https://saved-provider.test', apiKey: 'saved-key', model: 'text-model', captchaModel: 'vision-model' });
    const data = apiType === 'openai' ? { choices: [{ message: { content: ' ABC ' } }] } : apiType === 'claude' ? { content: [{ type: 'text', text: ' ABC ' }] } : { candidates: [{ content: { parts: [{ text: ' ABC ' }] } }] };
    h.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from(JSON.stringify(data)) })));
    const result = await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' });
    const call = h.calls.at(-1);
    check('saved ' + apiType + ' captcha request preserves text protocol', result.success && result.data === 'ABC' && call.url.startsWith('https://saved-provider.test/') && (call.options.body.includes('vision-model') || call.url.includes('vision-model')) && !JSON.stringify(result).includes('saved-key'));
    check('OCR prompt comes from single shared prompt library ' + apiType, call.options.body.includes(h.context.OmitonePrompt.CAPTCHA_PROMPT));
  }
  h.local.config.enableCaptcha = false;
  check('disabled captcha never spends request', !(await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' })).success);
  // ---- 批次 13-C：验证码不得把密钥发给用户没选过的厂商，空回复要说出为什么 ----
  // 现场（2026-11-11 真实页面）：storage 里的 config 没有 apiUrl（背景读的是**原始**配置，
  // 不合并 content.js 那套默认值），旧代码于是兜底发到 DEFAULT_OPENAI_BASE=api.minimaxi.com，
  // 拿 DeepSeek 的密钥去敲 MiniMax 的门 → 永远 401，而日志只写「请求失败（401）」，
  // 既不说是谁拒的，也不说为什么 —— 用户只能反复核对密钥抄没抄错。
  h.local.config.enableCaptcha = true;
  Object.assign(h.local.config, { apiType: 'openai', apiUrl: '', apiKey: 'saved-key', model: 'text-model', captchaModel: 'vision-model' });
  count = h.calls.length;
  const blankUrl = await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' });
  check('apiUrl 留空时验证码一个请求都不发（不再兜底发给别的厂商）', !blankUrl.success && h.calls.length === count, JSON.stringify(blankUrl));
  check('留空被拒时理由点名「地址没填」', /地址没填/.test(String(blankUrl.error || '')), JSON.stringify(blankUrl));
  Object.assign(h.local.config, { apiUrl: 'https://api.deepseek.com', thinkingLevel: 'off' });
  h.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'a3F9' } }] })) })));
  const thinkCall = await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' });
  const thinkBody = JSON.parse(h.calls.at(-1).options.body);
  check('验证码请求带思考参数（走 libs/thinking.js 单一真源，off 档真的关掉 DeepSeek 思考）',
    thinkCall.success && thinkBody.thinking && thinkBody.thinking.type === 'disabled', JSON.stringify(thinkBody));
  check('验证码输出预算不再写死 1024（思考型模型会被截成空正文）', Number(thinkBody.max_tokens) >= 2048, String(thinkBody.max_tokens));
  h.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] })) })));
  const truncated = await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' });
  check('空回复把结束原因带上：length 说成「思考占满预算」',
    !truncated.success && /length/.test(String(truncated.error || '')), JSON.stringify(truncated));
  h.fetch(() => Promise.resolve(response({ status: 401, mime: 'application/json', data: Buffer.from('{}') })));
  const denied = await h.send('captcha_request', captcha, { image: 'data:image/png;base64,AQID' });
  check('识别失败的日志点名目标主机（401 要看得出是哪家拒的）',
    !denied.success && /api\.deepseek\.com/.test(String(denied.error || '')), JSON.stringify(denied));
  h.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from('{"ok":true}') })));
  check('popup API fetch supported', (await h.send('api_fetch', popup, { url: 'https://api.test', body: '{}' })).data.ok);
  h.fetch(() => Promise.resolve(response({ status: 404, mime: 'application/json', data: Buffer.from('{"error":"missing"}') })));
  check('API non-2xx retains status and JSON', (await h.send('api_fetch', study, { url: 'https://api.test', body: '{}' })).status === 404);
  h.fetch(() => Promise.resolve(response({ hang: true })));
  check('API body timeout aborts after headers', (await h.send('api_fetch', study, { url: 'https://api.test', timeoutMs: 15 })).code === 'timeout');

  // ── 章节切换（pushState）后的发送方身份 ───────────────────────────────
  // 学习通换章节是**同一个文档**里改 URL，而 sender.url 冻结在脚本注入那一刻。
  // 真页面实测（2026-11-11 毛概 9000049540→9000049541）：这条失配一旦判死，
  // 整节的通道永久 scope:'none' —— 不答题、不写日志、状态面板不动。
  // 放宽只认「浏览器实时 sender.tab.url 逐字等于 tabs.get + 同源 + 两边都是学习通」。
  const CH_A = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=9000049540';
  const CH_B = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=9000049541';
  const liveSender = (id, injectedUrl, liveUrl) =>
    ({ id: 'test-extension', tab: { id, url: liveUrl }, frameId: 0, url: injectedUrl });
  {
    const hs = harness();
    hs.update(1, CH_B);
    check('pushState chapter change keeps study scope',
      (await hs.send('get_page_scope', liveSender(1, CH_A, CH_B))).scope === 'study');
    hs.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from('{"ok":true}') })));
    const throughSwitch = await hs.send('api_fetch', liveSender(1, CH_A, CH_B), { url: 'https://api.test', body: '{}' });
    check('relaxed study scope really reaches the API', throughSwitch.success === true && hs.calls.length === 1);
    check('forged sender.tab cache still denied after chapter change',
      (await hs.send('get_page_scope', sender(1, CH_A))).scope === 'none');
    check('stale sender across origins denied',
      (await hs.send('get_page_scope', liveSender(1, 'https://evil.test/chapterA', CH_B))).scope === 'none');
    hs.update(1, 'https://evil.test/chapterB');
    check('chapter change never grants a non-chaoxing tab',
      (await hs.send('get_page_scope', liveSender(1, CH_A, 'https://evil.test/chapterB'))).scope === 'none');
    check('config is not readable through a denied stale sender',
      !(await hs.send('get_config', liveSender(1, CH_A, 'https://evil.test/chapterB'))).success);
    await hs.send('grant_captcha', popup, { tabId: 2, url: captcha.url });
    check('captcha grant stays URL-exact for a stale sender',
      (await hs.send('get_page_scope', liveSender(2, 'https://captcha.test/check?token=0', captcha.url))).scope === 'none');
    check('captcha grant still honored on exact URL',
      (await hs.send('get_page_scope', captcha)).scope === 'captcha');
  }
  // B1：提交卡死看门狗的预算用夹具逐格验，不靠等 45 秒。
  // 生产超时 5s 在这里换成 80ms —— 只换测试台的那把尺，不改生产判据。
  {
    const hb = harness(source => source.replace('var SUBMIT_GUARD_PING_MS = 5000;', 'var SUBMIT_GUARD_PING_MS = 80;'));
    hb.setPingResponder(() => ({ ok: true }));
    const g1 = await hb.send('quiz_submit_guard', study, { key: 'quiz-1', leaf: 'cur1', doc: 'doc-a' });
    check('B1 学习页提交前能登记 guard，并真的排上 alarm',
      g1.success === true && hb.session.quizSubmitGuards['1'].key === 'quiz-1' &&
      hb.alarmCalls.some(call => call.name === 'omitone:quiz-submit-watch' && !call.clear));
    const guardAt = hb.session.quizSubmitGuards['1'].at;
    await hb.send('quiz_submit_guard', study, { key: 'quiz-1', leaf: 'cur1b', doc: 'doc-a' });
    check('B1 同一页面实例重复登记只更新 leaf，不把 45 秒起点续命',
      hb.session.quizSubmitGuards['1'].at === guardAt &&
      hb.session.quizSubmitGuards['1'].leaf === 'cur1b');
    await new Promise(resolve => setTimeout(resolve, 8));
    await hb.send('quiz_submit_guard', study, { key: 'quiz-1', leaf: 'cur1b', doc: 'doc-b' });
    check('B1 新页面实例重新起算 45 秒，但保留已经用掉的 reloads',
      hb.session.quizSubmitGuards['1'].at > guardAt &&
      hb.session.quizSubmitGuards['1'].reloads === 0);
    hb.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 120));
    check('B1 到点 ping 得到回应 → 清账、一次都不重载',
      !hb.session.quizSubmitGuards['1'] && hb.reloadCalls.length === 0);
    hb.setPingResponder(null);
    await hb.send('quiz_submit_guard', study, { key: 'quiz-2', leaf: 'cur2' });
    hb.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 220));
    check('B1 ping 不应答 → 只重载 1 次，guard 保留且 reloads=1',
      hb.reloadCalls.length === 1 && hb.session.quizSubmitGuards['1'] &&
      hb.session.quizSubmitGuards['1'].reloads === 1);
    hb.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 220));
    check('B1 第二次仍不应答 → 第 2 次重载，reloads=2',
      hb.reloadCalls.length === 2 && hb.session.quizSubmitGuards['1'] &&
      hb.session.quizSubmitGuards['1'].reloads === 2);
    hb.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 260));
    check('B1 第三次 → 记 24h 放弃账、清 guard、最后一次重载交页（总 3 次，不再多）',
      hb.reloadCalls.length === 3 && !hb.session.quizSubmitGuards['1'] &&
      hb.session.quizSubmitHung['quiz-2'] && hb.session.quizSubmitHung['quiz-2'].leaf === 'cur2');
    check('B1 give-up 同时写本地摘要（浏览器重启后 session 没了也认得出同一卷）',
      !!hb.local.quizSubmitGiveUpMirror && !!hb.local.quizSubmitGiveUpMirror['quiz-2']);
    const hungState = await hb.send('quiz_submit_hung_state', study);
    check('B1 页面重载后能读回 hung 账（key + leaf）',
      hungState.success === true && hungState.entries.some(e => e.key === 'quiz-2' && e.leaf === 'cur2'));
    const seen = await hb.send('quiz_submit_hung_seen', study, { key: 'quiz-2' });
    check('B1 页面接手后清掉 hung 账（本地放弃名单接管 24h）',
      seen.success === true && !hb.session.quizSubmitHung['quiz-2']);
    check('B1 页面接手后本地摘要也一起清掉（不再把这一卷留成 24h 黑名单）',
      !hb.local.quizSubmitGiveUpMirror || !hb.local.quizSubmitGiveUpMirror['quiz-2']);
    await hb.send('quiz_submit_guard', study, { key: 'quiz-3', leaf: 'cur3' });
    hb.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb.remove(1);
    hb.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 120));
    check('B1 标签页没了 → 清账、不重载外站、不再多一次 reload',
      !hb.session.quizSubmitGuards['1'] && hb.reloadCalls.length === 3);
    const badGuard = await hb.send('quiz_submit_guard', captcha, { key: 'x' });
    check('B1 非学习页不能登记提交看门狗',
      badGuard.success === false && !hb.session.quizSubmitGuards['2']);
  }
  // B1 边界：pong 缺失要分“没注入/真卡死”，give-up 后不再重新武装，alarm 读失败要自己续命。
  {
    const hb2 = harness(source => source.replace('var SUBMIT_GUARD_PING_MS = 5000;', 'var SUBMIT_GUARD_PING_MS = 80;'));
    hb2.setPingResponder(() => ({ ok: false, why: 'no-page' }));
    await hb2.send('quiz_submit_guard', study, { key: 'edge-1', leaf: 'cur1', doc: 'doc-1' });
    hb2.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb2.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 150));
    check('B1 page.js 未注入（no-page）→ 清账、不重载、不拉黑',
      !hb2.session.quizSubmitGuards['1'] && hb2.reloadCalls.length === 0);
    hb2.setPingResponder(() => ({ ok: true, doc: 'doc-other' }));
    await hb2.send('quiz_submit_guard', study, { key: 'edge-2', leaf: 'cur2', doc: 'doc-mine' });
    hb2.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb2.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 150));
    check('B1 页面实例已换（结果页/下一节）→ 清账、不重载',
      !hb2.session.quizSubmitGuards['1'] && hb2.reloadCalls.length === 0);
    hb2.tabs.get(1).discarded = true;
    hb2.setPingResponder(() => ({ ok: true, doc: 'doc-live' }));
    await hb2.send('quiz_submit_guard', study, { key: 'edge-dorm', leaf: 'cur4', doc: 'doc-dorm' });
    hb2.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hb2.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 150));
    check('B1 标签被休眠（discarded）→ 只顺延，不重载、不拉黑',
      !!hb2.session.quizSubmitGuards['1'] && hb2.reloadCalls.length === 0);
    hb2.tabs.get(1).discarded = false;
    delete hb2.session.quizSubmitGuards['1'];
    hb2.session.quizSubmitGiveUps = { '1|edge-3': { tab: 1, key: 'edge-3', at: Date.now() } };
    const ignored = await hb2.send('quiz_submit_guard', study, { key: 'edge-3', leaf: 'cur3', doc: 'doc-3' });
    check('B1 同一卷已 give-up → 新 guard 被忽略，不重新武装',
      ignored.success === true && !hb2.session.quizSubmitGuards['1']);
    const realGet = hb2.context.chrome.storage.session.get;
    hb2.context.chrome.storage.session.get = function () { throw new Error('storage down'); };
    const beforeAlarms = hb2.alarmCalls.length;
    hb2.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 300));
    hb2.context.chrome.storage.session.get = realGet;
    check('B1 storage 读超时吃掉一拍时，仍会重新排 alarm（不会永久静默）',
      hb2.alarmCalls.slice(beforeAlarms).some(call => call.name === 'omitone:quiz-submit-watch' && !call.clear));
  }
  // B1 重启：session 会被浏览器清空，本地摘要必须单独认得出同一卷（不靠 tabId）。
  {
    const hbRestart = harness(source => source.replace('var SUBMIT_GUARD_PING_MS = 5000;', 'var SUBMIT_GUARD_PING_MS = 80;'), {
      local: { quizSubmitGiveUpMirror: {
        'restart-key': { key: 'restart-key', leaf: 'curR', at: Date.now() }
      } }
    });
    const ignoredRestart = await hbRestart.send('quiz_submit_guard', study,
      { key: 'restart-key', leaf: 'curR', doc: 'doc-restart' });
    check('B1 session 清空（等价重启）后，本地摘要仍让同一卷的新 guard 被忽略',
      ignoredRestart.success === true && !(hbRestart.session.quizSubmitGuards || {})['1']);
  }
  // B1 顺延到顶：标签长时间未完成加载，不许静默删账；先重载一次交页，仍不 ready 才停表，且不记 24h 放弃账。
  {
    const hbDefer = harness();
    hbDefer.tabs.get(1).status = 'loading';
    await hbDefer.send('quiz_submit_guard', study, { key: 'defer-slow', leaf: 'curD', doc: 'docD' });
    hbDefer.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hbDefer.session.quizSubmitGuards['1'].deferredAt = Date.now() - 11 * 60 * 1000;
    hbDefer.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 200));
    check('B1 顺延到顶第一次：先重载一次队页，guard 留在账上（不静默删账）',
      hbDefer.reloadCalls.length === 1 && !!hbDefer.session.quizSubmitGuards['1'] &&
      hbDefer.session.quizSubmitGuards['1'].deferReloads === 1);
    hbDefer.session.quizSubmitGuards['1'].at = Date.now() - 60000;
    hbDefer.session.quizSubmitGuards['1'].deferredAt = Date.now() - 11 * 60 * 1000;
    hbDefer.triggerAlarm();
    await new Promise(resolve => setTimeout(resolve, 200));
    check('B1 顺延到顶第二次：停表但不记 24h 放弃账（未完成加载不是卷子卡死的证据）',
      !hbDefer.session.quizSubmitGuards['1'] && hbDefer.reloadCalls.length === 1 &&
      !(hbDefer.session.quizSubmitGiveUps || {})['1|defer-slow'] &&
      !hbDefer.local.quizSubmitGiveUpMirror);
  }
  // 负控：把放宽整条撤掉，换章节那一问必须重新变回 'none'（否则上面几条是假绿）。
  const noSwitch = harness(source => mutation(source,
    'if (sender.url === tab.url || sameDocumentSwitch(sender, tab)) return tab;',
    'if (sender.url === tab.url) return tab;'));
  noSwitch.update(1, CH_B);
  const switchProbe = await noSwitch.send('get_page_scope', liveSender(1, CH_A, CH_B));
  assert.throws(() => assert.equal(switchProbe.scope, 'study'), assert.AssertionError);
  check('negative control detects removed chapter-change tolerance', switchProbe.scope === 'none');
  // Negative controls mutate only the VM source, never the shared working tree.
  function mutation(source, anchor, replacement) {
    assert.ok(source.includes(anchor), 'mutation anchor must actually exist');
    return source.replace(anchor, replacement);
  }
  // 锚点要唯一：background.js 里 isPopup() 也有一处 frameId 判断，
  // 只写 'sender.frameId !== 0' 会改到那一处，真正的入口守卫没被动过，负控就假绿。
  const badFrame = harness(source => mutation(source, 'sender.frameId !== 0 || !sender.tab', 'false'));
  badFrame.fetch(() => Promise.resolve(response({ mime: 'application/json', data: Buffer.from('{}') })));
  const frameProbe = await badFrame.send('api_fetch', { ...study, frameId: 7 }, { url: 'https://api.test' });
  assert.throws(() => assert.equal(frameProbe.success, false), assert.AssertionError);
  check('negative control detects removed top-frame authorization', frameProbe.success === true);
  const bad404 = harness(source => mutation(source,
    "if (!response.ok) return { success: false, status: response.status, error: '验证码图片拉取失败（HTTP ' + response.status + '）—— 将自动换图重试' };",
    "if (!response.ok) return { success: true, status: response.status, dataUrl: 'bad' };"));
  bad404.fetch(() => Promise.resolve(response({ status: 404 })));
  const statusProbe = await bad404.send('fetch_image_dataurl', study, { url: 'https://images.test/a.png' });
  assert.throws(() => assert.equal(statusProbe.success, false), assert.AssertionError);
  check('negative control detects false-success image 404 regression', statusProbe.success === true);
  const badProjection = harness();
  const project = badProjection.context.OmitonePolicy.publicConfig;
  badProjection.context.OmitonePolicy.publicConfig = config => ({ ...project(config, 'study'), apiKey: config.apiKey });
  const secretProbe = badProjection.context.OmitonePolicy.publicConfig(badProjection.local.config, 'study');
  assert.throws(() => assert.equal(secretProbe.apiKey, undefined), assert.AssertionError);
  check('negative control detects credential projection leak', secretProbe.apiKey === 'secret-key');
  // ── 批次 484（队列 #295）：页面自报「这一趟我要自己送回学习页」那一路由，在真 worker 里跑一整趟 ──
  // 集成层（`tools/integration-test.js` 295-*）证的是账与判据；这一层证的是**路由本身**：
  // 消息进得来、形状与归属拦得住、回执说得出口、回来的那条日志真落进了持久化的日志环。
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const STUDY_A = 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=7&clazzid=3';
  const STUDY_A_CH2 = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=99&courseId=7&clazzid=3';
  const PORTAL_A = 'https://i.mooc.chaoxing.com/space/index?t=1700000000000';
  const mkH = harness();
  mkH.update(1, STUDY_A);
  await tick();
  mkH.update(1, PORTAL_A);
  await tick();
  // ⚠️ 自报是从**被顶走那一页**发出去的（`sender.url` 必须等于标签页当下地址，路由先证这一点才碰账）：
  //    现场这一页在 `i.chaoxing.com/base` 或用户中心，回去才是 `mooc1...studentstudy` —— 两页不同源，
  //    而 `policy.isChaoxingUrl` 认 chaoxing 全域，所以这一格的归属判的是「还在站点里」，不是「还在学习页」。
  const mkOk = await mkH.send('study_return_mark', sender(1, PORTAL_A), { href: STUDY_A });
  const ledgerAfterMark = () => copy((mkH.session.omitoneStudyTabs || {})['1'] || {});
  const markedRec = ledgerAfterMark();   // ⚠️ 回到学习页那一发会把自报作废：必须**先冻结快照**再比（账上存的是活对象）
  mkH.update(1, STUDY_A_CH2);
  await tick();
  const backLog = (mkH.local.runtimeLogs || []).filter(e => e && e.message === 'study displaced, back on study page');
  check('自报从**被顶走那一页**发过来也收：合法形状回 marked，账上带 selfReturnAt/selfReturnHref —— 这枚标记就是后面那条起因格唯一的凭据',
    mkOk.success === true && mkOk.marked === true && mkOk.cell === 'marked' &&
    markedRec.selfReturnAt > 0 && markedRec.selfReturnHref === STUDY_A);
  check('worker 把起因落到补记那条日志里（跨真 tabs.onUpdated 与持久化日志环，不是打桩调用）：' +
    'deliveredBy=self-declared、rescues 照旧加一、正文说「有自报」；读完即作废（账上归零）',
    backLog.length === 1 && !!backLog[0].meta && backLog[0].meta.deliveredBy === 'self-declared' &&
    backLog[0].meta.rescues === 1 && backLog[0].meta.courseMatch === 'same' &&
    /有自报/.test(String(backLog[0].meta.hint)) &&
    ledgerAfterMark().selfReturnAt === 0 && ledgerAfterMark().selfReturnHref === '');
  const mkNoSecond = await mkH.send('study_return_mark', sender(1, STUDY_A_CH2), { href: STUDY_A_CH2 });
  check('没有被顶走过就没有资格自报：回到学习页之后同一枚标签页再自报，落 not-away 而不是 success',
    mkNoSecond.success === false && mkNoSecond.cell === 'not-away' && mkNoSecond.marked === false);
  const badShapes = await Promise.all([
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), {}),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), { href: STUDY_A, tabId: 99 }),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), { href: '' }),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), { href: 'javascript:alert(1)' }),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), { href: 'https://x.test/' + 'a'.repeat(400) }),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), ['https://mooc1.chaoxing.com/mycourse/studentstudy?a=1']),
    mkH.send('study_return_mark', sender(1, STUDY_A_CH2), null)
  ]);
  const ledgerUntouched = JSON.stringify(mkH.session.omitoneStudyTabs);
  check('归属对得上、只有形状不对时逐枚拒：多带一枚键、空串、非 http(s)、超长、数组、null 全落 invalid_payload，' +
    '且⛔ 一枚都不许带 cell 出来（`cell` 是「问到了但没记」，和「压根没答」得区分开；超长那格挡的是把整段地址尾巴塞进日志）',
    badShapes.every(r => r && r.success === false && r.code === 'invalid_payload' && r.cell === undefined));
  const wrongHome = await Promise.all([
    mkH.send('study_return_mark', popup, { href: STUDY_A }),
    mkH.send('study_return_mark', { id: 'test-extension', url: 'https://evil.test/x', frameId: 0 }, { href: STUDY_A }),
    mkH.send('study_return_mark', sender(1, STUDY_A, 3), { href: STUDY_A }),
    mkH.send('study_return_mark', { id: 'other-extension', url: STUDY_A, frameId: 0 }, { href: STUDY_A })
  ]);
  check('自报只认「这一枚标签页当下就站在站点页上」那一格身份：弹窗、站外页、子帧、别家扩展发来的都被挡在门外，' +
    '而且⛔ 连账都不许碰（现场被顶走那一页在 `i.mooc.chaoxing.com`，它仍算站点页 —— 归属判的是「还在站点里」，不是「还在学习页」）',
    wrongHome.every(r => r && r.success === false && r.code === 'forbidden_sender') &&
    JSON.stringify(mkH.session.omitoneStudyTabs) === ledgerUntouched);
  mkH.tabs.set(9, { id: 9, active: true, url: STUDY_A });
  const mkGhost = await mkH.send('study_return_mark', sender(9, STUDY_A), { href: STUDY_A });
  check('账上不认得这枚标签页时明说 no-ledger（⛔ 回 success 冒充记上了 —— 页面会以为证人到位、回来那格只能落 none-on-record）',
    mkGhost.success === false && mkGhost.cell === 'no-ledger' && mkGhost.marked === false &&
    !((mkH.session.omitoneStudyTabs || {})['9']));
  // 落盘断言总数，供 `npm run check` 第 22 项核对文档里写的「worker 单测 N 项」（批次 354，队列 #153）。
  // 为什么只能由这一趟自己交：check() 的调用点有在循环里的，静态数出来不等于跑出来的。
  // 只有全绿那一趟才落账 —— check() 一抛就走 main().catch，中途的 passed 是半截数，
  // 写进账本会把「这一趟废了」伪装成「worker 条数变少了」。
  let bgLedger;
  try {
    bgLedger = sourceFp.collect(['tools/background-test.js']);
  } catch (eFp) {
    bgLedger = null;
    console.log('  计数账的指纹算不出来：' + (eFp && eFp.message ? eFp.message : eFp) +
      ' —— 本次账本不带「跑的是哪一份源码」，文档核对只能当旧账读。');
  }
  try {
    fs.writeFileSync(path.join(root, '.workbuddy', 'bg-counts.json'), JSON.stringify({
      assertions: passed,
      failed: 0,
      passed: true,
      at: new Date().toISOString(),
      fp: bgLedger ? bgLedger.fp : '',
      fpFiles: bgLedger ? bgLedger.count : 0,
      fpOf: 'tools/background-test.js',
      parts: bgLedger ? sourceFp.shortParts(bgLedger.parts) : {}
    }, null, 2));
  } catch (eLedger) {
    console.log('  计数账没写成：' + (eLedger && eLedger.message ? eLedger.message : eLedger) +
      ' —— check 第 22 项那一族只能继续拿上一份旧账核文档，这一趟当失败收口。');
    process.exitCode = 1;
  }
  console.log('\n' + passed + ' background assertions passed.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
