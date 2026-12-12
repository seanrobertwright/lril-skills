/* player.js — slide player: navigation, resume, completion rules, exit.
 *
 * Reads window.COURSE (generated data/course.js). Workday rules honored here:
 *  - commit on every slide change (not just exit)
 *  - slide-viewed completion threshold (default 90%, never require 100%)
 *  - explicit Save & Exit affordance; Terminate wired to pagehide
 *  - everything runs in the launch frame — no popups, no new windows
 */
"use strict";
(function () {
  var course = window.COURSE;
  var slides = course.slides;
  var total = slides.length;
  var hasQuiz = !!(course.quiz && course.quiz.enabled && course.quiz.questions.length);
  var locked = course.navigation === "locked";
  var autoAdvance = course.audio && course.audio.autoAdvance !== false;

  var state = {
    cur: 0,                  // current slide index (0-based); total === quiz view
    furthest: 0,             // furthest content slide reached
    visited: [],             // bool per slide
    done: [],                // media finished per slide (drives locked nav)
    quizAttempt: 0,
    quizScore: null,
    quizPassed: null,
    quizAnswers: null,
    completed: false
  };
  for (var i = 0; i < total; i++) { state.visited.push(false); state.done.push(false); }

  var stage = document.getElementById("stage");
  var toc = document.getElementById("toc");
  var btnPrev = document.getElementById("btn-prev");
  var btnNext = document.getElementById("btn-next");
  var btnReplay = document.getElementById("btn-replay");
  var btnExit = document.getElementById("btn-exit");
  var counter = document.getElementById("counter");
  var progressFill = document.getElementById("progress-fill");
  var banner = document.getElementById("banner");
  var currentMedia = null;

  /* ---------- persistence ---------- */

  // Keeps suspend_data parseable: if the full state is over the LMS limit,
  // drop the stored quiz answers (nothing reads them back) rather than let
  // the wrapper refuse the save.
  function serialize() {
    var json = serializeWith(state.quizAnswers);
    return json.length > SCORM.maxSuspend() ? serializeWith(null) : json;
  }

  function serializeWith(answers) {
    return JSON.stringify({
      v: 1,
      c: state.cur,
      f: state.furthest,
      vis: state.visited.map(function (b) { return b ? 1 : 0; }).join(""),
      qa: state.quizAttempt,
      qs: state.quizScore,
      qp: state.quizPassed,
      ans: answers,
      done: state.completed ? 1 : 0
    });
  }

  function restore(json) {
    try {
      var d = JSON.parse(json);
      if (!d || d.v !== 1) return;
      state.cur = Math.min(d.c || 0, total);
      state.furthest = Math.min(d.f || 0, total - 1);
      if (d.vis) {
        for (var i = 0; i < total && i < d.vis.length; i++) {
          state.visited[i] = d.vis.charAt(i) === "1";
          state.done[i] = state.visited[i]; // previously seen slides count as done
        }
      }
      state.quizAttempt = d.qa || 0;
      state.quizScore = (d.qs === undefined) ? null : d.qs;
      state.quizPassed = (d.qp === undefined) ? null : d.qp;
      state.quizAnswers = d.ans || null;
      state.completed = d.done === 1;
    } catch (e) { /* corrupt suspend data — start fresh */ }
  }

  function save() {
    SCORM.saveState(String(state.cur), serialize());
    SCORM.commit();
  }

  /* ---------- completion rules ---------- */

  function visitedCount() {
    var n = 0;
    for (var i = 0; i < total; i++) if (state.visited[i]) n++;
    return n;
  }

  function evaluateCompletion() {
    if (state.completed) return;
    if (course.completion.rule === "quiz") return; // quiz submit drives it
    // Round the required count up, but never require every slide on a deck of
    // 2+ slides: 90% of 9 slides would otherwise mean 9 of 9, and Workday may
    // not register a 100% rule.
    var need = Math.ceil(total * course.completion.slidesViewedPercent / 100);
    need = Math.max(1, Math.min(total - 1, need));
    if (visitedCount() >= need) {
      state.completed = true;
      SCORM.setCompleted(null);
      showBanner("Course complete — your completion has been recorded. Use Save & Exit to finish.");
    }
  }

  function onQuizDone(result) {
    state.quizAttempt++;
    state.quizScore = result.scorePct;
    state.quizPassed = result.passed;
    state.quizAnswers = result.answers;
    if (result.passed) {
      state.completed = true;
      showBanner("Passed with " + result.scorePct + "% — your result has been recorded. Use Save & Exit to finish.");
    }
    // One-burst report; on a failed attempt this still records the attempt —
    // a later retake overwrites with fresh values (Workday retake handling).
    SCORM.reportQuiz(result.scorePct, result.passed, result.interactions, state.quizAttempt);
    save();
    updateChrome();
  }

  function showBanner(msg) {
    banner.textContent = msg;
    banner.classList.remove("hidden");
  }

  /* ---------- rendering ---------- */

  function tocEntries() {
    var items = slides.map(function (s, i) { return { idx: i, label: s.title || ("Slide " + (i + 1)) }; });
    if (hasQuiz) items.push({ idx: total, label: course.quiz.title || "Quiz" });
    return items;
  }

  function canNavTo(idx) {
    if (idx === state.cur) return true;
    if (idx === total) return quizUnlocked();
    if (!locked) return true;
    return idx <= state.furthest + 1 && (idx <= state.furthest || state.done[state.furthest]);
  }

  function quizUnlocked() {
    if (!hasQuiz) return false;
    if (locked) return state.visited[total - 1] && state.done[total - 1];
    return state.visited[total - 1];
  }

  function buildToc() {
    toc.innerHTML = "";
    tocEntries().forEach(function (entry) {
      var li = document.createElement("li");
      var tick = document.createElement("span");
      tick.className = "tick";
      var isQuiz = entry.idx === total;
      var seen = isQuiz ? state.quizPassed === true : state.visited[entry.idx];
      tick.innerHTML = seen ? "&#10004;" : "&#9675;";
      li.appendChild(tick);
      var lab = document.createElement("span");
      lab.textContent = entry.label;
      li.appendChild(lab);
      if (seen) li.classList.add("visited");
      if (entry.idx === state.cur) li.classList.add("current");
      if (!canNavTo(entry.idx)) li.classList.add("locked");
      else li.addEventListener("click", function () { goTo(entry.idx); });
      toc.appendChild(li);
    });
  }

  function stopMedia() {
    if (currentMedia) {
      try { currentMedia.pause(); } catch (e) { /* not started */ }
      currentMedia = null;
    }
  }

  function markDone(idx) {
    if (!state.done[idx]) {
      state.done[idx] = true;
      updateChrome();
    }
  }

  function showSlide(idx) {
    stopMedia();
    stage.innerHTML = "";
    var s = slides[idx];
    state.cur = idx;
    if (!state.visited[idx]) state.visited[idx] = true;
    if (idx > state.furthest) state.furthest = idx;

    if (s.type === "video") {
      var vid = document.createElement("video");
      vid.src = s.media;
      vid.controls = true;
      vid.autoplay = true;
      vid.playsInline = true;
      vid.addEventListener("ended", function () {
        markDone(idx);
        if (autoAdvance) setTimeout(function () { if (state.cur === idx) next(); }, 800);
      });
      stage.appendChild(vid);
      currentMedia = vid;
    } else {
      var img = document.createElement("img");
      img.src = s.media;
      img.alt = s.title || ("Slide " + (idx + 1));
      stage.appendChild(img);
      if (s.audio) {
        var aud = document.createElement("audio");
        aud.src = s.audio;
        aud.autoplay = true;
        aud.addEventListener("ended", function () {
          markDone(idx);
          if (autoAdvance) setTimeout(function () { if (state.cur === idx) next(); }, 800);
        });
        stage.appendChild(aud);
        currentMedia = aud;
      } else {
        markDone(idx); // silent slide: immediately navigable
      }
    }
    evaluateCompletion();
    updateChrome();
    save();
  }

  function showQuiz() {
    stopMedia();
    stage.innerHTML = "";
    state.cur = total;
    QUIZ.start(stage, course.quiz, onQuizDone, null);
    updateChrome();
  }

  function goTo(idx) {
    if (!canNavTo(idx)) return;
    if (idx === total) showQuiz();
    else showSlide(idx);
  }

  function next() {
    if (state.cur < total - 1) goTo(state.cur + 1);
    else if (hasQuiz && state.cur === total - 1) goTo(total);
  }

  function prev() {
    if (state.cur > 0) goTo(Math.min(state.cur, total) - 1);
  }

  function updateChrome() {
    buildToc();
    var onQuizView = state.cur === total;
    counter.textContent = onQuizView ? "Quiz" : (state.cur + 1) + " / " + total;
    progressFill.style.width = Math.round((visitedCount() / total) * 100) + "%";
    btnPrev.disabled = state.cur === 0;
    var atEnd = onQuizView || (state.cur === total - 1 && !hasQuiz);
    var nextBlocked = locked && !onQuizView && !state.done[state.cur];
    var quizGate = state.cur === total - 1 && hasQuiz && !quizUnlocked();
    btnNext.disabled = atEnd || nextBlocked || quizGate;
    var s = slides[state.cur];
    btnReplay.disabled = onQuizView || !(s && (s.type === "video" || s.audio));
  }

  function exitCourse() {
    save();
    SCORM.finish(state.completed ? "normal" : "suspend");
    document.getElementById("exit-msg").textContent = state.completed
      ? "Your completion has been recorded."
      : "Your progress has been saved — you can resume where you left off.";
    document.getElementById("exit-overlay").classList.remove("hidden");
    try { window.close(); } catch (e) { /* browser refused; overlay is enough */ }
  }

  /* ---------- boot ---------- */

  document.getElementById("course-title").textContent = course.meta.title;
  document.title = course.meta.title;

  SCORM.init();
  SCORM.markStarted();
  var prior = SCORM.readState();
  if (prior.suspend) restore(prior.suspend);

  btnPrev.addEventListener("click", prev);
  btnNext.addEventListener("click", next);
  btnReplay.addEventListener("click", function () {
    if (currentMedia) { currentMedia.currentTime = 0; currentMedia.play(); }
  });
  btnExit.addEventListener("click", exitCourse);

  // Safety net: browsers kill pages without warning; suspend so nothing is lost.
  window.addEventListener("pagehide", function () {
    if (!SCORM.terminated()) {
      SCORM.saveState(String(state.cur), serialize());
      SCORM.finish(state.completed ? "normal" : "suspend");
    }
  });

  if (state.completed && banner) {
    showBanner("You have already completed this course.");
  }
  goTo(Math.min(state.cur, hasQuiz ? total : total - 1));
})();
