/* scorm-wrapper.js — unified SCORM 1.2 / SCORM 2004 content-side wrapper.
 *
 * Workday-hardened behavior (see references/workday-learning.md):
 *  - Quiz results (interactions + score + status) are written in ONE burst at
 *    submit time — never incrementally (Workday's overnight batch captures
 *    interim scores otherwise).
 *  - For no-quiz courses, SCORM 2004 success_status is left untouched
 *    (Workday treats completed + unknown as a successful completion; an
 *    explicit non-passed value can surface as a failed grade).
 *  - Commit is expected after every meaningful checkpoint (player calls it on
 *    slide changes) because proxy/idle timeouts can kill exit-time commits.
 *  - Interaction IDs are prefixed with the course identifier and attempt
 *    number (reused IDs corrupt Workday quiz reports).
 */
"use strict";
var SCORM = (function () {
  var VERSION = (window.COURSE && COURSE.meta.scormVersion === "1.2") ? "1.2" : "2004";
  var COURSE_ID = (window.COURSE && COURSE.meta.identifier) || "course";
  var api = null;
  var connected = false;
  var terminated = false;
  var startMs = Date.now();
  var offlineStore = {};   // fallback store when no LMS API is found (dev/preview)
  var F = null;            // version-specific API function names
  var EL = null;           // version-specific data model element names

  function log(msg) { if (window.console) console.log("[SCORM " + VERSION + "] " + msg); }

  function findIn(win, name) {
    var hops = 0;
    try {
      while (win && hops < 100) {
        if (win[name]) return win[name];
        if (win.parent === win) break;
        win = win.parent;
        hops++;
      }
    } catch (e) { /* cross-origin frame — stop looking in this chain */ }
    return null;
  }

  function locate(name) {
    var found = findIn(window, name);
    if (!found && window.opener) found = findIn(window.opener, name);
    return found;
  }

  function raw(fn, args) {
    if (!api) return "true";
    try {
      return String(api[fn].apply(api, args || []));
    } catch (e) {
      log("exception in " + fn + ": " + e.message);
      return "false";
    }
  }

  function init() {
    startMs = Date.now();
    if (VERSION === "1.2") {
      api = locate("API");
      F = { init: "LMSInitialize", term: "LMSFinish", get: "LMSGetValue",
            set: "LMSSetValue", commit: "LMSCommit", err: "LMSGetLastError" };
      EL = { location: "cmi.core.lesson_location", suspend: "cmi.suspend_data",
             entry: "cmi.core.entry", exit: "cmi.core.exit",
             sessionTime: "cmi.core.session_time", status: "cmi.core.lesson_status",
             scoreRaw: "cmi.core.score.raw", scoreMin: "cmi.core.score.min",
             scoreMax: "cmi.core.score.max" };
    } else {
      api = locate("API_1484_11");
      F = { init: "Initialize", term: "Terminate", get: "GetValue",
            set: "SetValue", commit: "Commit", err: "GetLastError" };
      EL = { location: "cmi.location", suspend: "cmi.suspend_data",
             entry: "cmi.entry", exit: "cmi.exit",
             sessionTime: "cmi.session_time", completion: "cmi.completion_status",
             success: "cmi.success_status", scoreRaw: "cmi.score.raw",
             scoreMin: "cmi.score.min", scoreMax: "cmi.score.max",
             scoreScaled: "cmi.score.scaled" };
    }
    if (!api) {
      log("no LMS API found — offline mode (nothing will be tracked)");
      return false;
    }
    connected = raw(F.init, [""]) === "true";
    log("initialized: " + connected);
    return connected;
  }

  function get(el) {
    if (!api) return offlineStore[el] || "";
    var v = raw(F.get, [el]);
    return (v === "null" || v === "undefined") ? "" : v;
  }

  function set(el, val) {
    if (!api) { offlineStore[el] = String(val); return true; }
    return raw(F.set, [el, String(val)]) === "true";
  }

  function commit() {
    if (api && !terminated) raw(F.commit, [""]);
  }

  /* Mark the attempt started so the LMS never shows a launched course as
     "not attempted". */
  function markStarted() {
    if (VERSION === "1.2") {
      var s = get(EL.status);
      if (s === "" || s === "not attempted") set(EL.status, "incomplete");
    } else {
      var c = get(EL.completion);
      if (c === "" || c === "not attempted" || c === "unknown") set(EL.completion, "incomplete");
    }
  }

  /* passed: true | false | null. null = content-only completion (no quiz) —
     in 2004, success_status is deliberately left alone (Workday rule). */
  function setCompleted(passed) {
    if (VERSION === "1.2") {
      set(EL.status, passed === null ? "completed" : (passed ? "passed" : "failed"));
    } else {
      set(EL.completion, "completed");
      if (passed !== null) set(EL.success, passed ? "passed" : "failed");
    }
  }

  function pad(n, len) {
    var s = String(n);
    while (s.length < (len || 2)) s = "0" + s;
    return s;
  }

  function nowTime12() {
    var d = new Date();
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  /* One-burst quiz report: interactions, score, status, single commit.
   * interactions: [{id, type, response, correctPattern, correct}]
   *   type: "choice" | "true-false" | "multiple" (multiple maps to choice)
   */
  function reportQuiz(scorePct, passed, interactions, attempt) {
    var prefix = "cmi.interactions.";
    var stamp = new Date().toISOString().replace(/\.\d+Z$/, "");
    for (var i = 0; i < interactions.length; i++) {
      var it = interactions[i];
      var base = prefix + i + ".";
      var uid = COURSE_ID + "_" + it.id + "_a" + attempt;
      set(base + "id", uid);
      set(base + "type", it.type === "multiple" ? "choice" : it.type);
      if (VERSION === "1.2") {
        set(base + "time", nowTime12());
        set(base + "student_response", it.response);
        set(base + "correct_responses.0.pattern", it.correctPattern);
        set(base + "result", it.correct ? "correct" : "wrong");
      } else {
        set(base + "timestamp", stamp);
        set(base + "learner_response", it.response);
        set(base + "correct_responses.0.pattern", it.correctPattern);
        set(base + "result", it.correct ? "correct" : "incorrect");
      }
    }
    set(EL.scoreMin, "0");
    set(EL.scoreMax, "100");
    set(EL.scoreRaw, String(Math.round(scorePct)));
    if (VERSION === "2004") set(EL.scoreScaled, String(Math.round(scorePct) / 100));
    setCompleted(passed);
    commit();
  }

  function readState() {
    return { entry: get(EL.entry), location: get(EL.location), suspend: get(EL.suspend) };
  }

  function maxSuspend() {
    return VERSION === "1.2" ? 4096 : 64000;
  }

  // Never writes a cut-off string: a truncated JSON value cannot be parsed on
  // resume, which would silently restart the learner at slide 1. If it is too
  // long, the previous suspend_data is kept and only the location is updated.
  function saveState(location, suspendJson) {
    var max = maxSuspend();
    set(EL.location, location);
    if (suspendJson.length > max) {
      log("suspend_data too long (" + suspendJson.length + " > " + max + ") — not saved");
      return;
    }
    set(EL.suspend, suspendJson);
  }

  function fmtSession12(ms) {
    var t = Math.floor(ms / 1000);
    return pad(Math.floor(t / 3600), 4) + ":" + pad(Math.floor(t / 60) % 60) + ":" + pad(t % 60);
  }

  function fmtSession2004(ms) {
    var t = Math.floor(ms / 1000);
    return "PT" + Math.floor(t / 3600) + "H" + (Math.floor(t / 60) % 60) + "M" + (t % 60) + "S";
  }

  /* exitMode: "suspend" (resume later) | "normal" (attempt is finished). */
  function finish(exitMode) {
    if (terminated) return;
    var elapsed = Date.now() - startMs;
    set(EL.sessionTime, VERSION === "1.2" ? fmtSession12(elapsed) : fmtSession2004(elapsed));
    if (VERSION === "1.2") {
      set(EL.exit, exitMode === "suspend" ? "suspend" : "");
    } else {
      set(EL.exit, exitMode === "suspend" ? "suspend" : "normal");
    }
    commit();
    raw(F.term, [""]);
    terminated = true;
    log("terminated (exit=" + exitMode + ")");
  }

  return {
    version: VERSION,
    init: init,
    connected: function () { return connected; },
    terminated: function () { return terminated; },
    get: get,
    set: set,
    commit: commit,
    markStarted: markStarted,
    setCompleted: setCompleted,
    reportQuiz: reportQuiz,
    readState: readState,
    saveState: saveState,
    maxSuspend: maxSuspend,
    finish: finish
  };
})();
