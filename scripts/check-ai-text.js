'use strict';

// Fails if any request to the AI is built without aiRequest() (lib/ai-text.js),
// the one function that keeps NASB text out of what is sent.
//
//   node scripts/check-ai-text.js
//
// Reads the code only: no server, no network, no AI call.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', '.claude', 'data', 'geo', 'orig', 'test-output', 'backups']);
const SELF = 'scripts/check-ai-text.js', LIB = 'lib/ai-text.js';

function codeFiles(dir, out = []) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) codeFiles(full, out); }
    else if (/\.(?:c|m)?js$/.test(e.name)) out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
  });
  return out;
}

const problems = [];
let requests = 0, users = 0;
codeFiles(ROOT).filter(f => f !== SELF && f !== LIB).forEach(file => {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  // Whole-line comments only: a comment never holds a call, and quotes stay as they are.
  const code = src.replace(/^[ \t]*\/\/.*$/gm, m => ' '.repeat(m.length));
  const bad = (index, why) => problems.push(file + ':' + code.slice(0, index).split('\n').length + '  ' + why);

  const sdk = /@anthropic-ai\//.test(code);
  for (const m of code.matchAll(/api\.anthropic\.com|@anthropic-ai\/(?!sdk['"])|['"](?:openai|@google\/gen[^'"]*|@aws-sdk\/client-bedrock[^'"]*)['"]/g)) {
    if (!file.startsWith('public/')) bad(m.index, 'reaches an AI service another way: ' + m[0]);
  }
  if (!sdk && !/\bmessages\s*\.\s*(?:create|stream|parse|batches)\b/.test(code)) return;
  if (sdk) users++;

  // Every use of the client's messages: only .create( or .stream( and only aiRequest(.
  for (const m of code.matchAll(/\bmessages\s*\??\.\s*(create|stream|parse|batches|countTokens|toolRunner)\b(\s*\(\s*)?/g)) {
    requests++;
    const next = code.slice(m.index + m[0].length);
    if (!/^(?:create|stream)$/.test(m[1]) || !m[2] || !/^aiRequest\s*\(/.test(next)) bad(m.index, 'an AI request is not built with aiRequest()');
  }
  for (const m of code.matchAll(/\b(?:client|api|anthropic)\s*(?:\??\.\s*(?:beta|completions|post)\b|\[|\??\.\s*messages\b(?!\s*\??\.\s*(?:create|stream|parse|batches|countTokens|toolRunner)\b))/gi)) {
    bad(m.index, 'the AI client is used in a way this check cannot follow');
  }
  if (/\baiRequest\b/.test(code)) {
    if (!/const\s*\{[^}]*\baiRequest\b[^}]*\}\s*=\s*require\(['"][./]*(?:lib\/)?ai-text['"]\)/.test(code)) bad(0, 'aiRequest does not come from lib/ai-text.js');
    for (const m of code.matchAll(/\b(?:function\s+aiRequest|aiRequest\s*(?::|=[^=>]))/g)) bad(m.index, 'aiRequest is replaced here');
  }
});

if (!requests) problems.push('no AI request was found at all: this check no longer reads the code correctly');
if (problems.length) {
  console.error('AI TEXT CHECK FAILED\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log('AI text check passed: ' + requests + ' AI requests in ' + users + ' files, all built with aiRequest().');
