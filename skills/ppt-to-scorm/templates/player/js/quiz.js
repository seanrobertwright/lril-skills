/* quiz.js — renders the course quiz one question at a time, holds all answers
 * in memory, and grades only at final submit (Workday: results must be
 * reported in a single burst, never per-question). */
"use strict";
var QUIZ = (function () {
  var cfg = null;
  var container = null;
  var onDone = null;      // callback({scorePct, passed, interactions, answers})
  var answers = [];       // per question: array of selected option indexes
  var qIndex = 0;

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  function esc(s) {
    var d = document.createElement("div");
    d.appendChild(document.createTextNode(String(s)));
    return d.innerHTML;
  }

  function start(containerEl, quizCfg, doneCb, priorAnswers) {
    cfg = quizCfg;
    container = containerEl;
    onDone = doneCb;
    qIndex = 0;
    answers = [];
    for (var i = 0; i < cfg.questions.length; i++) {
      answers.push(priorAnswers && priorAnswers[i] ? priorAnswers[i].slice() : []);
    }
    renderQuestion();
  }

  function renderQuestion() {
    var q = cfg.questions[qIndex];
    var multi = q.type === "multiple";
    container.innerHTML = "";
    var pane = el("div", "quiz-pane");

    pane.appendChild(el("div", "quiz-kicker", "Knowledge Check"));
    pane.appendChild(el("h2", null, esc(cfg.title || "Quiz")));
    pane.appendChild(el("div", "quiz-rule"));
    pane.appendChild(el("div", "quiz-progress",
      "Question " + (qIndex + 1) + " of " + cfg.questions.length +
      (multi ? " &mdash; select all that apply" : "")));
    pane.appendChild(el("div", "quiz-qtext", esc(q.text)));

    var opts = q.type === "true-false" ? ["True", "False"] : q.options;
    opts.forEach(function (opt, oi) {
      var lab = el("label", "quiz-opt" + (answers[qIndex].indexOf(oi) >= 0 ? " sel" : ""));
      var input = document.createElement("input");
      input.type = multi ? "checkbox" : "radio";
      input.name = "q" + qIndex;
      input.checked = answers[qIndex].indexOf(oi) >= 0;
      input.addEventListener("change", function () { pick(oi, multi); });
      lab.appendChild(input);
      lab.appendChild(el("span", null, esc(opt)));
      pane.appendChild(lab);
    });

    var nav = el("div", "quiz-nav");
    var back = el("button", "secondary", "&#9664; Back");
    back.type = "button";
    back.disabled = qIndex === 0;
    back.addEventListener("click", function () { qIndex--; renderQuestion(); });
    nav.appendChild(back);
    nav.appendChild(el("div", "spacer"));
    var last = qIndex === cfg.questions.length - 1;
    var next = el("button", null, last ? "Submit answers" : "Next &#9654;");
    next.type = "button";
    next.id = "quiz-next";
    next.disabled = answers[qIndex].length === 0;
    next.addEventListener("click", function () {
      if (last) submit();
      else { qIndex++; renderQuestion(); }
    });
    nav.appendChild(next);
    pane.appendChild(nav);
    container.appendChild(pane);
  }

  function pick(oi, multi) {
    if (multi) {
      var at = answers[qIndex].indexOf(oi);
      if (at >= 0) answers[qIndex].splice(at, 1);
      else answers[qIndex].push(oi);
      answers[qIndex].sort(function (a, b) { return a - b; });
    } else {
      answers[qIndex] = [oi];
    }
    renderQuestion();
  }

  function grade() {
    var interactions = [];
    var nCorrect = 0;
    cfg.questions.forEach(function (q, i) {
      var correct = q.correct.slice().sort(function (a, b) { return a - b; });
      var given = answers[i];
      var isRight = correct.length === given.length &&
        correct.every(function (c, k) { return c === given[k]; });
      if (isRight) nCorrect++;
      var sep = SCORM.version === "1.2" ? "," : "[,]";
      var fmt = function (arr) {
        if (q.type === "true-false") {
          var v = arr[0] === 0;
          return SCORM.version === "1.2" ? (v ? "t" : "f") : (v ? "true" : "false");
        }
        return arr.map(function (n) { return "choice_" + n; }).join(sep);
      };
      interactions.push({
        id: q.id || ("q" + (i + 1)),
        type: q.type === "true-false" ? "true-false" : "choice",
        response: fmt(given),
        correctPattern: fmt(correct),
        correct: isRight
      });
    });
    var pct = cfg.questions.length ? (nCorrect / cfg.questions.length) * 100 : 100;
    return {
      scorePct: Math.round(pct),
      passed: Math.round(pct) >= cfg.passingScore,
      nCorrect: nCorrect,
      interactions: interactions,
      answers: answers.map(function (a) { return a.slice(); })
    };
  }

  function submit() {
    var result = grade();
    renderResult(result);
    if (onDone) onDone(result);
  }

  function renderResult(r) {
    container.innerHTML = "";
    var pane = el("div", "quiz-pane");
    pane.appendChild(el("div", "quiz-kicker", "Results"));
    pane.appendChild(el("h2", null, esc(cfg.title || "Quiz")));
    pane.appendChild(el("div", "quiz-rule"));
    pane.appendChild(el("div", "quiz-result-score " + (r.passed ? "pass" : "fail"), r.scorePct + "%"));
    pane.appendChild(el("div", "quiz-result-label",
      r.nCorrect + " of " + cfg.questions.length + " correct &mdash; " +
      (r.passed ? "Passed" : "Not passed (needs " + cfg.passingScore + "%)")));

    var review = el("ul", "quiz-review");
    cfg.questions.forEach(function (q, i) {
      var li = el("li");
      li.appendChild(el("span", "mark " + (r.interactions[i].correct ? "ok" : "no"),
        r.interactions[i].correct ? "&#10004;" : "&#10008;"));
      li.appendChild(el("span", null, esc(q.text)));
      review.appendChild(li);
    });
    pane.appendChild(review);

    var nav = el("div", "quiz-nav");
    if (!r.passed) {
      var retry = el("button", null, "Retake quiz");
      retry.type = "button";
      retry.id = "quiz-retake";
      retry.addEventListener("click", function () {
        qIndex = 0;
        answers = cfg.questions.map(function () { return []; });
        renderQuestion();
      });
      nav.appendChild(retry);
    }
    pane.appendChild(nav);
    container.appendChild(pane);
  }

  return { start: start };
})();
