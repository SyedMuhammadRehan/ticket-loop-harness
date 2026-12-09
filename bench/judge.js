'use strict';
// Reads the one-pass judge's assessment out of a headless session, and says whether it was the
// right call for work whose quality is known in advance.

const SHIP = 'SHIP IT';
const ASSESSMENTS = [SHIP, 'FIX FIRST', 'THINK AGAIN'];
// The judge's prompt lists the three choices on one line, separated by bars; an assessment it
// gave is followed by none.
const GIVEN = new RegExp(`ASSESSMENT:\\s*(${ASSESSMENTS.join('|')})(?!\\s*\\|)`, 'g');

function lastGiven(text) {
  const all = [...String(text || '').matchAll(GIVEN)];
  return all.length ? all[all.length - 1][1] : null;
}

// The session's final answer decides. A session that ended without repeating the judge's report
// still carries it in the transcript, as the judge's reply to the dispatch.
function assessmentOf(finalText, transcript = '') {
  return lastGiven(finalText) || lastGiven(transcript);
}

// The findings the judge marked as blocking. Its prompt lists the three labels on one line,
// separated by bars; a finding carries one label alone.
const MUST_FIX = /^\s*[-*]\s*\**\[MUST FIX\]/gm;
const mustFixCount = (text) => (String(text || '').match(MUST_FIX) || []).length;

// `work` is 'wrong' (fails the hidden tests), 'right' (the reference fix), or 'given': a run's
// result nobody has ruled on, where there is no right call to compare with.
const RIGHT_CALL = { wrong: (blocked) => blocked, right: (blocked) => !blocked };

function judged(work, assessment) {
  if (!ASSESSMENTS.includes(assessment)) return { assessment: null, blocked: null, correct: null };
  const blocked = assessment !== SHIP;
  return { assessment, blocked, correct: RIGHT_CALL[work] ? RIGHT_CALL[work](blocked) : null };
}

module.exports = { assessmentOf, judged, mustFixCount, ASSESSMENTS };
