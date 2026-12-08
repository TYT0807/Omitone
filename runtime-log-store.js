/**
 * Worker-only log store; no chrome, DOM, network or storage globals.
 * create({ read, write, authorize, now }) -> { handle(message, sender) }.
 * read/write/authorize must settle within the host's deadline (background chromeCall: 5s).
 * That deadline is not what bounds the ring: a full read+write of a 1 MB ring measured
 * 180.1 ms median / 193.7 ms max (Edge 158, own temp profile, 2026-12-08), so the byte
 * budget below is the real ceiling and the storage quota above it is not the bottleneck.
 * Every instance owns its queue. Production creates exactly one instance per worker.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OmitoneRuntimeLogStore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // Two bounds, never one: how many entries the ring keeps, versus how many requests may
  // wait for the queue. A single constant carried both, so a bigger ring also meant a
  // bigger pile of in-flight closures.
  var RING_MAX = 1200;
  var RING_BYTE_BUDGET = 320 * 1024;
  var PENDING_MAX = 200;
  var QUEUE_WAIT_MS = 15000;

  function failure(code) { return { success: false, code: code, error: code }; }
  function cleanLogMeta(value, depth) {
    if (value == null || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') return value.slice(0, 2000);
    if (depth >= 4) return '[truncated]';
    if (Array.isArray(value)) return value.slice(0, 30).map(function (item) { return cleanLogMeta(item, depth + 1); });
    if (typeof value !== 'object') return null;
    var result = Object.create(null);
    Object.keys(value).slice(0, 30).forEach(function (key) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
      result[key.slice(0, 100)] = /api.?key|token|authorization|password|secret|cookie/i.test(key)
        ? '[redacted]' : cleanLogMeta(value[key], depth + 1);
    });
    return result;
  }

  // Serialized bytes of one ring entry, minus the brackets of the one-item array used to
  // stringify it. Entry separators in the real payload are not counted — 1200 of them is 1 KB.
  function entryBytes(entry) {
    var text;
    try { text = JSON.stringify([entry]); } catch (e) { return 1; }
    return typeof text === 'string' ? Math.max(text.length - 2, 1) : 1;
  }

  function trimRing(logs) {
    var kept = logs.length > RING_MAX ? logs.slice(-RING_MAX) : logs;
    var total = 0;
    for (var index = kept.length - 1; index >= 0; index--) {
      total += entryBytes(kept[index]);
      // Never empty the ring for one oversized entry: the newest log is the evidence.
      if (total > RING_BYTE_BUDGET) return kept.slice(Math.min(index + 1, kept.length - 1));
    }
    return kept;
  }

  function normalizeLogEntry(payload, now) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || Object.keys(payload).some(function (key) { return ['time', 'level', 'message', 'meta'].indexOf(key) === -1; })
      || typeof payload.message !== 'string' || payload.message.length > 2000
      || ['info', 'warn', 'error', 'debug'].indexOf(payload.level || 'info') === -1) return null;
    var meta;
    try {
      meta = cleanLogMeta(payload.meta == null ? null : payload.meta, 0);
      if (JSON.stringify(meta).length > 8000) meta = { note: 'log metadata too large' };
    } catch (e) { meta = { note: 'log metadata unavailable' }; }
    return { time: typeof payload.time === 'number' && Number.isFinite(payload.time) && payload.time > 0 ? payload.time : now(),
      level: payload.level || 'info', message: payload.message, meta: meta };
  }

  function create(dependencies) {
    if (!dependencies || ['read', 'write', 'authorize', 'now'].some(function (key) {
      return typeof dependencies[key] !== 'function';
    })) throw new TypeError('Log store requires read, write, authorize and now functions');
    // Capture the host capabilities once; callers cannot replace an existing store's authority.
    var read = dependencies.read, write = dependencies.write;
    var authorize = dependencies.authorize, now = dependencies.now;
    var logQueue = Promise.resolve();
    var logPending = 0;

    function handle(message, sender) {
      if (!message || (message.type !== 'runtime_log_append' && message.type !== 'runtime_log_clear')) {
        return Promise.resolve(failure('unknown_message'));
      }
      var clear = message.type === 'runtime_log_clear';
      var item = clear ? null : normalizeLogEntry(message.payload, now);
      if ((!clear && !item) || (clear && message.payload != null)) return Promise.resolve(failure('invalid_log'));
      if (logPending >= PENDING_MAX) return Promise.resolve(failure('log_queue_full'));
      logPending++;
      var expiresAt = now() + QUEUE_WAIT_MS;
      var task = logQueue.then(function () {
        if (now() > expiresAt) return failure('log_queue_expired');
        return Promise.resolve(authorize(sender, clear)).then(function (allowed) {
          if (allowed !== true) return failure('forbidden_sender');
          if (clear) return Promise.resolve(write([])).then(function () { return { success: true }; });
          return Promise.resolve(read()).then(function (stored) {
            var logs = Array.isArray(stored) ? stored : [];
            logs.push(item);
            var nextLogs = trimRing(logs);
            return Promise.resolve(write(nextLogs)).then(function () { return { success: true }; });
          });
        });
      }).catch(function () { return failure('log_storage_failed'); }).finally(function () { logPending--; });
      logQueue = task.catch(function () {});
      return task;
    }
    return Object.freeze({ handle: handle });
  }
  return Object.freeze({ create: create });
});