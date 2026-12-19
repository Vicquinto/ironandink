// Finish a study, or fail: a member must never receive a study that was cut
// off by a token limit.
//
// Every study runs with STUDY_MAX_TOKENS (Opus 5.5 allows up to 128K output
// tokens on the synchronous Messages API). If a call still stops at the limit,
// the study is CONTINUED before anything is sent to the member:
//
//   - Opus 5.5 rejects a request that ends on a prefilled assistant turn, so a
//     continuation is [user: the original request] [assistant: the study so far]
//     [user: CONTINUE_INSTRUCTION] and the model writes the next part.
//   - Before continuing, the text is cut back to the last clean boundary (the
//     end of the last complete paragraph, else line, else sentence), so a stop
//     mid-word, mid-sentence or inside a {{verse:...}} marker never reaches the
//     join: the unfinished paragraph is written again in full by the next part.
//   - The parts are joined with the boundary's own separator; if the next part
//     starts by repeating the last paragraph(s) or with a "continuing" note,
//     that is removed.
//   - No study text at all (the limit was spent thinking): start over, once.
//   - At most MAX_CONTINUATIONS continuations. Still unfinished, any other
//     unfinished stop, or an empty study: IncompleteStudyError. The caller
//     returns an error and no text.
//
// Scripture injection is NOT done here: the caller runs it on the joined text.
//
// Also used for the highlight panel's AI answers (routes/library.js,
// routes/dictionary.js), with two options that leave a study unchanged:
//   messages            — the starting conversation (an Ask with history), in
//                         place of the single userMessage; a continuation adds
//                         [assistant: the answer so far] [user: instruction]
//                         after it, a restart sends it again as it was.
//   continueInstruction — the instruction sent after the text so far, in
//                         place of the study one (ANSWER_CONTINUE_INSTRUCTION).
'use strict';

const STUDY_MAX_TOKENS  = 64000;
const MAX_CONTINUATIONS = 2;
const MAX_RESTARTS      = 1;

const CONTINUE_INSTRUCTION = 'Your study above was cut off by a length limit before it was finished. Continue it exactly where it stops: begin with the next paragraph after the last one shown. Do not repeat anything already written, do not restart, summarize or introduce, and do not add any comment, note or heading about continuing. Write the rest of the study, including every remaining required section and heading, in the same voice and format, using {{verse:Book Chapter:Verse}} markers as instructed.';

const ANSWER_CONTINUE_INSTRUCTION = 'Your answer above was cut off by a length limit before it was finished. Continue it exactly where it stops: begin with the next sentence after the last one shown. Do not repeat anything already written, do not restart, summarize or introduce, and do not add any comment or note about continuing. Keep the same voice and format, and use {{verse:...}} and {{place:...}} markers exactly as instructed.';

class IncompleteStudyError extends Error {
  constructor(reason, info) {
    super('study incomplete: ' + reason);
    this.name = 'IncompleteStudyError';
    this.reason = reason;
    this.info = info || {};
  }
}

function textOf(message) {
  return ((message && message.content) || []).filter(b => b.type === 'text').map(b => b.text).join('');
}

// Cut back to the last clean boundary. Returns { kept, sep } where sep is the
// separator that belongs between kept and whatever comes next ('' if nothing kept).
function cutToSafeBoundary(text) {
  let kept = '', sep = '';
  const para = text.lastIndexOf('\n\n');
  if (para > 0) { kept = text.slice(0, para); sep = '\n\n'; }
  else {
    const line = text.lastIndexOf('\n');
    if (line > 0) { kept = text.slice(0, line); sep = '\n'; }
    else {
      const m = [...text.matchAll(/[.!?]["”’)\]]*(?=\s)/g)].pop();
      if (m) { kept = text.slice(0, m.index + m[0].length); sep = ' '; }
    }
  }
  kept = kept.replace(/\s+$/, '');
  // Never leave an unclosed {{verse:...}} marker in what is kept (a paragraph
  // cut already prevents it; this is the backstop for line/sentence cuts).
  const open = kept.lastIndexOf('{{');
  if (open !== -1 && kept.indexOf('}}', open) === -1) {
    return cutToSafeBoundary(kept.slice(0, open));
  }
  return { kept, sep: kept ? sep : '' };
}

const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase();

// Remove from the start of `next` anything that repeats the end of `base`
// (up to its last three paragraphs) and any "continuing" note.
function stripRepeat(base, next) {
  let paras = next.replace(/^\s+/, '').split(/\n\s*\n/);
  const baseParas = base.split(/\n\s*\n/).filter(p => p.trim());
  // A leading note about continuing (the instruction forbids it; this is the backstop).
  if (paras.length > 1 && /^\(?\[?\s*(continu(ing|ed|ation)|picking up|resuming|here is the (rest|continuation))\b/i.test(paras[0].trim()) && paras[0].length < 200) {
    paras = paras.slice(1);
  }
  for (let k = Math.min(3, baseParas.length, paras.length); k >= 1; k--) {
    const tail = baseParas.slice(-k).map(norm).join('\n');
    const head = paras.slice(0, k).map(norm).join('\n');
    if (tail === head) { paras = paras.slice(k); break; }
  }
  return paras.join('\n\n').replace(/^\s+/, '');
}

function joinParts(kept, sep, next) {
  const rest = stripRepeat(kept, next);
  if (!kept) return rest;
  if (!rest) return kept;
  return kept + sep + rest;
}

// call(messages) → a finished Message (the caller streams it). Returns
// { text, continuations, restarts, outputTokens: [per call] }.
// Throws IncompleteStudyError, a refusal error (from onRefusal), or the SDK's own error.
async function generateCompleteStudy({ call, userMessage, messages: startMessages, continueInstruction = CONTINUE_INSTRUCTION, onRefusal, onLimit, maxContinuations = MAX_CONTINUATIONS }) {
  let restarts = 0, continuations = 0;
  let kept = '', sep = '';
  const outputTokens = [];
  const start = Array.isArray(startMessages) ? startMessages.slice() : [{ role: 'user', content: userMessage }];
  let messages = start;

  for (;;) {
    const message = await call(messages);
    outputTokens.push(message && message.usage ? message.usage.output_tokens : null);
    if (message.stop_reason === 'refusal') {
      throw onRefusal ? onRefusal(message) : Object.assign(new Error('refusal'), { isRefusal: true });
    }

    const piece = textOf(message);
    const full = continuations === 0 ? piece : joinParts(kept, sep, piece);

    if (message.stop_reason === 'end_turn' || message.stop_reason === 'stop_sequence') {
      if (!full.trim()) throw new IncompleteStudyError('empty', { continuations, restarts, outputTokens });
      return { text: full, continuations, restarts, outputTokens };
    }
    if (message.stop_reason !== 'max_tokens') {
      // e.g. model_context_window_exceeded: treat as unfinished, never deliver.
      throw new IncompleteStudyError('stop_reason ' + message.stop_reason, { continuations, restarts, outputTokens });
    }

    // Stopped at the limit.
    if (onLimit) onLimit({ continuations, restarts, outputTokens: outputTokens[outputTokens.length - 1] });
    let cut = cutToSafeBoundary(full);
    // Text already kept is complete: never cut back into it (a continuation
    // that wrote nothing, or too little to reach a new boundary).
    if (continuations > 0 && cut.kept.length < kept.length) cut = { kept, sep };
    if (!cut.kept.trim()) {
      // No usable study text yet: start over, once.
      if (restarts >= MAX_RESTARTS) throw new IncompleteStudyError('no text after restart', { continuations, restarts, outputTokens });
      restarts++; continuations = 0; kept = ''; sep = '';
      messages = start;
      continue;
    }
    if (continuations >= maxContinuations) {
      throw new IncompleteStudyError('still unfinished after ' + continuations + ' continuations', { continuations, restarts, outputTokens });
    }
    kept = cut.kept; sep = cut.sep; continuations++;
    messages = start.concat([
      { role: 'assistant', content: kept },
      { role: 'user', content: continueInstruction },
    ]);
  }
}

module.exports = {
  STUDY_MAX_TOKENS, MAX_CONTINUATIONS, MAX_RESTARTS, CONTINUE_INSTRUCTION, ANSWER_CONTINUE_INSTRUCTION,
  IncompleteStudyError, generateCompleteStudy, cutToSafeBoundary, joinParts, stripRepeat, textOf,
};
