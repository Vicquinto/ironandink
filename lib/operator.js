// ─── Who operates Iron & Ink ─────────────────────────────────────────────────
// The single place the operator's name is set. Every public page that names the
// operator (Privacy, Terms, Cancellation & Refund) reads it from here, so a
// change of name — for example once a company is formed — is one edit.
// Do not describe the operator as a company, LLC or other entity anywhere unless
// one actually exists.
const { escapeHtml } = require('./html');

const OPERATOR_NAME = 'Oreg Studios';

module.exports = {
  OPERATOR_NAME,
  operatorHtml: () => escapeHtml(module.exports.OPERATOR_NAME),
};
