(function () {
  'use strict';

  // A study shared with this member alongside its Study Notes, read only
  // (routes/study-shares.js), with "Save to my Library" (shared-copy.js). The
  // stored text is rendered with the shared renderer (which ends in the sanitizer);
  // nothing here can note, highlight, bookmark or change it.
  var BOOT = window.SHARED_STUDY_BOOT || {};
  var copySlot = document.getElementById('sharedCopySlot');
  if (copySlot && window.IronInkSharedCopy && BOOT.shareId) copySlot.appendChild(window.IronInkSharedCopy.control(BOOT.shareId, BOOT.copyId));
  // The study's type, as the Library card shows it (shared study-badges.js).
  var typeSlot = document.getElementById('sharedStudyTypeBadge');
  if (typeSlot && window.studyTypeBadge) typeSlot.innerHTML = window.studyTypeBadge(BOOT.studyType);
  // The reading level it was worded at, if it has one.
  var readingSlot = document.getElementById('sharedStudyReadingLevel');
  if (readingSlot && window.studyReadingLevelLabel) readingSlot.innerHTML = window.studyReadingLevelLabel(BOOT.readingLevel);
  // Its length: words a reader sees and reading time.
  var lengthSlot = document.getElementById('sharedStudyLength');
  if (lengthSlot && window.studyLengthLabel) lengthSlot.innerHTML = window.studyLengthLabel(String(BOOT.content || ''));
  var body = document.getElementById('sharedStudyBody');
  if (!body) return;
  if (window.renderMarkdown) body.innerHTML = window.renderMarkdown(String(BOOT.content || ''));
  else body.textContent = String(BOOT.content || '');
  // Opposing Views: the fixed Part 1 note and the Part 2 Hide / Show button.
  if (BOOT.studyType === 'opposing' && window.IronInkOpposingViews) {
    window.IronInkOpposingViews.enhance(body, {});
  }
})();
