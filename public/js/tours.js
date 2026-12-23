/**
 * The guided tours, one per page (the pages are listed in lib/tour-pages.js).
 *
 * Each page has a `computer` tour of 3 or 4 steps and, if it suits a small
 * screen, a `phone` tour of 3 (also used on tablets). A page without `phone`
 * has no tour there.
 *
 * A step:
 *   target    what it points at. A list means the first one that is showing.
 *   through   the target runs on to this neighbour, and one highlight takes in both
 *             (a list as for target)
 *   on        which side of the target the box sits on (computer only)
 *   dock      'top' puts the box at the top of a phone, for words that say “below”
 *   pad       extra space around a small target, in pixels
 *   title, text
 *   optional  the target may rightly be missing (Start here when nothing is published)
 *   ifFirst   opening words added when this step turns out to be the first
 *   examples  the words in “quotes” are examples, not names of buttons
 *
 * After any change here, or to a page with a tour, run: node scripts/check-tours.js
 */

const WELCOME = 'Welcome to Iron & Ink. We’re glad you’re here.';

const startHere = {
  target: '.start-here-card', on: 'bottom', optional: true,
  title: 'A good place to begin',
  text: WELCOME + ' These five studies explain the doctrines of grace: how God saves sinners, from beginning to end. You can read them or listen to them.',
};
const pickUp = {
  target: '.sm-snap-sub', through: ['.sm-snap-more', '.sm-snap-recent', '.sm-snap-empty'], on: 'top',   // the first heading there: Currently studying
  title: 'Pick up where you left off',
  text: 'The studies you’re working on will show here, so you can go straight back to them.',
};

const topic = {
  target: '#topicInput', on: 'bottom', examples: true,
  title: 'What would you like to study?',
  text: 'Type a topic, a Bible passage or a question, such as “justification”, “Romans 9” or “Why do we suffer?”',
};
const kinds = {
  target: '#studyTypePicker', on: 'bottom',
  title: 'Choose a kind of study',
  text: 'Each card is a different kind of study. Not sure? Type your topic, then press “Suggest a study type”.',
};
const generate = {
  target: '#generateBtn', on: 'bottom',
  title: 'Make your study',
  text: 'Press this and your study is written for you. When it’s ready, press “Save to Library” to keep it.',
};

const yourStudies = {
  // The first study, or the line that says there are none yet.
  target: ['#studyCardsGrid .study-card', '#studyCardsGrid .library-empty', '#studyCardsGrid'], on: 'bottom',
  title: 'Your studies live here',
  text: 'Each study you save will show here. Open one to listen to it, mark it up, or go through it with a teacher.',
};
const libraryTabs = {
  target: '.lib-tab[data-tab="dialogues"]', through: '.lib-tab[data-tab="notes"]', on: 'bottom',
  title: 'Dialogues and notes too',
  text: 'Use these tabs to find the dialogues you’ve saved and the notes you’ve written.',
};
const filters = {
  target: '#filterTag', through: '#filterStatus', on: 'bottom',
  title: 'Find a study again',
  text: 'As your Library grows, use these to show only certain studies, such as the ones you’ve completed.',
};

const passage = {
  target: '#bookSelect', through: '#chapterSelect', on: 'bottom',
  title: 'Choose a passage',
  text: 'Pick any book and chapter of the Bible here.',
};
const dictionary = {
  target: '#scriptureDictTab', on: 'bottom',
  title: 'Look up a name or word',
  text: 'The Bible Dictionary explains people, places and words from Scripture.',
};

export const TOURS = {

  dashboard: {
    computer: [
      startHere,
      {
        target: '#sidebarNav a[href="/study"]', on: 'right', ifFirst: WELCOME,
        title: 'Make your own study',
        text: 'When you have a topic, passage or question of your own, open Study. The rest of the site is in this menu too.',
      },
      pickUp,
      {
        target: '.help-link', on: 'right',
        title: 'Need a hand?',
        text: 'Help explains each part of the site. You can see a page’s tour again with “Show me around” at the top of that page.',
      },
    ],
    phone: [
      startHere,
      {
        // The whole menu on a tablet wide enough to show it.
        target: ['#mobileMenuBtn', '#sidebarNav'], ifFirst: WELCOME,
        title: 'Make your own study',
        text: 'Everything is in this menu. Open Study to make a study of your own, and Library to find the ones you save.',
      },
      pickUp,
    ],
  },

  study: {
    computer: [
      topic, kinds, generate,
      {
        target: '#planStudyBtn', on: 'bottom',
        title: 'Not sure where to start?',
        text: 'Talk it through here first. The planner helps you turn an idea into a study.',
      },
    ],
    phone: [topic, kinds, generate],
  },

  library: {
    computer: [yourStudies, libraryTabs, filters],
    // The two menus only: on a phone the tag box is on a line of its own, and one
    // highlight around all three would take in the Select button too.
    phone: [yourStudies, libraryTabs, { ...filters, target: '#filterRating' }],
  },

  scripture: {
    computer: [
      passage,
      {
        // The first verse, or the heading while a chapter is loading.
        target: ['#scriptureBody .scripture-verse', '#scriptureHeading'], on: 'top',
        title: 'Look closer',
        text: 'Click at the start of a verse or phrase, hold the button down, and drag to the end. When you let go, a panel opens. There you can look up a word, ask a question or add a note.',
      },
      dictionary,
    ],
    phone: [
      passage,
      {
        target: ['#scriptureBody .verse-num', '#scriptureHeading'], dock: 'top', pad: 8,
        title: 'Save your place',
        text: 'Tap a verse number below to save your place. It will be waiting when you come back.',
      },
      dictionary,
    ],
  },

  // Lessons only: Check my understanding has other buttons (routes/teacher.js).
  teacher: {
    computer: [
      {
        target: '.teacher-study-pane', on: 'right',
        title: 'Your study stays open',
        text: 'Read along here while your teacher explains. The section you’re on is marked.',
      },
      {
        target: '#teacherQuickReplies', on: 'top',
        title: 'Go at your own pace',
        text: 'Press “Continue” to move on, or ask to go deeper or hear it more simply. You can also type your own question.',
      },
      {
        target: '#teacherEndBtn', on: 'bottom',
        title: 'Stop whenever you like',
        text: 'Your lesson is saved as you go. “End Session” shows what you understand well and what to look at again.',
      },
    ],
  },

  dialogue: {
    computer: [
      {
        target: '.entry-options', on: 'bottom',
        title: 'Choose what to discuss',
        text: 'Start with a new topic, or use a study you’ve saved.',
      },
      {
        target: '#adversarialPosition', on: 'bottom',
        title: 'Choose the other side',
        text: 'Pick a view to answer. The AI will argue for it as strongly as it can, and you defend the Reformed position.',
      },
      {
        target: '#beginDialogueBtn', on: 'top',
        title: 'Begin when you’re ready',
        text: 'When you end the session, you’ll see what you did well, where to sharpen, and what to study next.',
      },
    ],
  },

  rooms: {
    computer: [
      {
        target: '#startRoomBtn', on: 'bottom',
        title: 'Start a room',
        text: 'Open a room to study with others. You can let anyone join, or keep it private.',
      },
      {
        target: '#joinCodeInput', on: 'bottom',
        title: 'Join with a code',
        text: 'If someone gave you a room code, type it here and press “Join Room”.',
      },
      {
        target: '#roomsList', on: 'bottom',
        title: 'See what’s open',
        text: 'Rooms you can join show here. Inside, you read a study together and talk in the chat.',
      },
    ],
  },

};
