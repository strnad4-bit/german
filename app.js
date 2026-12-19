(() => {
'use strict';

const {
  decode, parseCsv, buildWords, buildViews, rate, status, isDue, oftenMissed, pick, mergeRecords, mergeSeen,
  dayNumber, shuffle, checkGerman, checkPlural, choices, articleRule,
} = window.Core;

// ---------- Small helpers ----------

const main = document.getElementById('main');

// h('p', { class: 'x', onclick }, 'text', child) – text is always inserted as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return el;
}

const SVG = {
  speaker: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  pause: '<path d="M8.5 6v12M15.5 6v12"/>',
};
function icon(name) {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SVG[name]}</svg>`;
  return t.content.firstChild;
}

const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

// ---------- Saved progress and settings ----------

const KEY = 'wortschatz.v1';
const TRACKS = ['meaning', 'article', 'plural'];
const DEFAULTS = { first: 'de', mode: 'cards', speak: true, size: 20 };
let state = load();
let saveFailed = false;

function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* start fresh */ }
  const out = { settings: { ...DEFAULTS, ...s.settings } };
  for (const t of TRACKS) out[t] = mergeRecords({}, s[t]);
  out.seen = mergeSeen({}, s.seen);
  return out;
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    saveFailed = false;
  } catch {
    saveFailed = true;
  }
}
function set(key, value) { state.settings[key] = value; save(); }

// ---------- Pronunciation ----------

const synth = window.speechSynthesis;
let voices = [];
const readVoices = () => { voices = synth?.getVoices() || []; };
readVoices();
synth?.addEventListener?.('voiceschanged', readVoices);

const germanVoice = () => {
  const de = voices.filter(v => /^de\b/i.test(v.lang.replace('_', '-')));
  return de.find(v => /^de-de/i.test(v.lang.replace('_', '-'))) || de[0];
};
// Some browsers report no voices at all until first use, so only an explicit "none" counts.
const canSpeak = () => !!synth && (voices.length === 0 || !!germanVoice());

let utterance;   // kept here because Chrome drops the "end" event of an unreferenced one
function speak(text, onend) {
  if (!canSpeak()) return false;
  if (synth.speaking || synth.pending) synth.cancel();
  const u = utterance = new SpeechSynthesisUtterance(text);
  u.lang = 'de-DE';
  u.voice = germanVoice() || null;
  u.rate = 0.9;
  if (onend) u.onend = onend;
  synth.speak(u);
  return true;
}
const spoken = w => w.articles.length === 1 ? `${w.article} ${w.de}` : w.de;
const autoSpeak = w => { if (state.settings.speak) speak(spoken(w)); };

const speakButton = (w, text = spoken(w)) => canSpeak() && h('button', {
  class: 'icon', type: 'button', 'aria-label': `Hear ${text}`, onclick: () => speak(text),
}, icon('speaker'));

// ---------- Shared pieces ----------

let words = [], views = [];

const articleEl = w => w.articles.length
  ? [h('span', { class: w.articles.length === 1 ? w.article : '' }, w.article), ' '] : [];
const german = (w, cls = '') => h('span', { class: `word ${cls}`, lang: 'de' }, articleEl(w), w.de);
const pluralText = w => w.pluralOnly ? 'plural only' : w.plurals.length ? `pl. ${w.plurals.join(' / ')}` : '';

const statusOf = w => status(state.meaning[w.id], state.seen[w.id]);
function tally(list) {
  const n = { known: 0, learning: 0, seen: 0, new: 0 };
  for (const w of list) n[statusOf(w)]++;
  return n;
}
function bar(list) {
  const n = tally(list), pc = x => `width:${100 * x / list.length}%`;
  return h('div', { class: 'bar', 'aria-hidden': 'true' }, 
    h('i', { style: pc(n.known) }), h('i', { class: 'learning', style: pc(n.learning) }), h('i', { class: 'seen', style: pc(n.seen) }));
}

function segmented(label, options, current, onpick) {
  const buttons = options.map(([value, text]) => h('button', {
    type: 'button', 'aria-pressed': String(value === current),
    onclick: e => {
      buttons.forEach(b => b.setAttribute('aria-pressed', String(b === e.currentTarget)));
      onpick(value);
    },
  }, text));
  return h('div', { class: 'seg', role: 'group', 'aria-label': label }, buttons);
}
const sideSwitch = () => segmented('Question language',
  [['de', 'German first'], ['cs', 'Czech first']], state.settings.first, v => set('first', v));

function show(nav, ...content) {
  document.body.classList.toggle('practising', nav === null);
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === nav) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  main.replaceChildren(...content.filter(Boolean));
}

// ---------- Today ----------

const flatLessons = id => views.find(v => v.id === id)?.groups.flatMap(g => g.lessons) || [];

function nextToLearn() {
  for (const id of ['frequency', 'topics']) {
    const lesson = flatLessons(id).find(l => l.words.some(w => statusOf(w) === 'new'));
    if (lesson) return lesson;
  }
  return null;
}

function renderToday() {
  const { settings } = state;
  // Ready to test: due again, or looked at in Learn mode and never tested.
  const due = words.filter(w => isDue(state.meaning[w.id]) || statusOf(w) === 'seen');
  const missed = words.filter(w => oftenMissed(state.meaning[w.id]));
  const next = nextToLearn();
  const n = tally(words);
  const started = n.new < words.length;
  const nouns = words.filter(w => w.articles.length === 1 && !w.pluralOnly);
  const withPlural = words.filter(w => w.plurals.length);
  const size = list => Math.min(settings.size, list.length);

  const review = h('section', { class: 'panel half' },
    h('h2', {}, 'Test'),
    due.length
      ? [
        h('p', { class: 'count' }, due.length.toLocaleString('en'), h('small', {}, due.length === 1 ? 'word to test' : 'words to test')),
        segmented('Test with', [['cards', 'Cards'], ['choice', 'Choice'], ['type', 'Typing']], settings.mode, v => set('mode', v)),
        h('button', {
          class: 'btn main', type: 'button',
          onclick: () => start({ title: 'Test', mode: settings.mode, words: shuffle(pick(due, state.meaning, settings.size)) }),
        }, due.length > settings.size ? `Test ${settings.size} now` : 'Test now'),
      ]
      : h('p', { class: 'muted' }, started
        ? 'Nothing to test right now. Words you get right come back after 3 days, then after 1, 2, 5 and 13 weeks.'
        : 'Words you have learned appear here. Already know some? Open a lesson and test yourself straight away.'));

  const lesson = next && h('section', { class: 'panel half' },
    h('h2', {}, 'Learn'),
    h('p', { class: 'muted' }, next.title),
    h('ul', { class: 'sample', lang: 'de' }, next.words.slice(0, 12).map(w => h('li', {}, german(w)))),
    h('div', { class: 'row' },
      h('button', {
        class: `btn ${due.length ? '' : 'main'}`, type: 'button',
        onclick: () => start({ title: next.title, mode: 'learn', words: next.words, lesson: next }),
      }, `Learn ${plural(next.words.length, 'word')}`),
      h('button', { class: 'btn', type: 'button', onclick: () => go(next.href) }, 'Open lesson')));

  const drill = (title, text, mode, list, recs) => h('section', { class: `panel ${missed.length ? '' : 'half'}` },
    h('h2', {}, title),
    h('p', { class: 'muted' }, text),
    h('button', {
      class: 'btn', type: 'button',
      onclick: () => start({ title, mode, words: shuffle(pick(list, recs, settings.size)) }),
    }, `Test ${size(list)}`));

  show('today',
    h('h1', { class: 'sr' }, 'Today'),
    h('div', { class: 'today' },
      lesson, review,
      nouns.length > 0 && drill('der, die or das?', 'Pick the article. Most common nouns first.', 'article', nouns, state.article),
      withPlural.length > 0 && drill('Plurals', 'Type the plural form.', 'plural', withPlural, state.plural),
      missed.length > 0 && drill('Often missed', `${plural(missed.length, 'word')} you got wrong three times or more.`, 'cards', missed, state.meaning),
      h('section', { class: 'panel full' },
        h('h2', {}, `${words.length.toLocaleString('en')} words`),
        bar(words),
        h('p', { class: 'key' },
          h('span', { class: 'known' }, `${n.known.toLocaleString('en')} known`),
          h('span', { class: 'learning' }, `${n.learning.toLocaleString('en')} learning`),
          h('span', { class: 'seen' }, `${n.seen.toLocaleString('en')} seen, not tested`),
          h('span', { class: 'new' }, `${n.new.toLocaleString('en')} new`)))));
}

// ---------- Lessons ----------

const searchable = s => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase();

function renderLessons(viewId) {
  const view = views.find(v => v.id === viewId) || views[0];
  const results = h('div', { class: 'stack' });

  const browse = () => {
    const groupEls = new Map(view.groups.map(g => [g, h('section', { class: 'group' },
      h('h2', { lang: g.lang, class: g.article }, g.name),
      h('div', { class: `tiles ${{ az: 'wide', frequency: 'five' }[view.id] || ''}` }, g.lessons.map(l => {
        const n = tally(l.words);
        return h('a', { class: 'tile', href: l.href },
          h('span', { lang: l.lang }, l.label),
          h('span', { class: 'sr' }, `${n.known} known, ${n.learning} learning, ${n.seen} seen of ${l.words.length}`),
          bar(l.words));
      })))]));
    return [
      segmented('Split words by', views.map(v => [v.id, v.name]), view.id, v => go(`#/lessons/${v}`, true)),
      view.id === 'az' && h('div', { class: 'jump', role: 'group', 'aria-label': 'Jump to letter' },
        view.groups.map(g => h('button', {
          type: 'button', onclick: () => groupEls.get(g).scrollIntoView(),
        }, g.name))),
      h('div', { class: 'letters' }, [...groupEls.values()]),
    ].filter(Boolean);
  };

  const find = () => {
    const q = searchable(search.value.trim());
    if (!q) return results.replaceChildren(...browse());
    const hits = words.filter(w => searchable(`${w.article} ${w.de} ${w.plurals.join(' ')} ${w.cs}`).includes(q))
      .sort((a, b) => searchable(b.de).startsWith(q) - searchable(a.de).startsWith(q));
    results.replaceChildren(
      h('p', { class: 'muted', role: 'status' }, hits.length > 60 ? `${hits.length} words found, showing 60` : plural(hits.length, 'word') + ' found'),
      wordList(hits.slice(0, 60)));
  };
  const search = h('input', {
    class: 'field', type: 'search', placeholder: 'Search German or Czech', 'aria-label': 'Search German or Czech',
    autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', oninput: find,
  });

  find();
  show('lessons', h('div', { class: 'stack' }, h('h1', {}, 'Lessons'), search, results));
}

const wordList = list => h('ul', { class: 'words' }, list.map(w => h('li', {},
  h('span', {}, german(w), ' ', h('span', { class: 'plural', lang: w.pluralOnly ? 'en' : 'de' }, pluralText(w))),
  h('span', { class: 'cs', lang: 'cs' }, w.cs),
  h('span', { class: 'state' }, statusOf(w)),
  speakButton(w))));

function renderLesson(lesson) {
  const list = lesson.words;
  const nouns = list.filter(w => w.articles.length === 1 && !w.pluralOnly);
  const withPlural = list.filter(w => w.plurals.length);
  const mode = (id, name, note, ws = list, cls = '') => ws.length > 0 && h('button', {
    class: `btn ${cls}`, type: 'button',
    onclick: () => {
      if (id !== 'article' && id !== 'plural') set('mode', id);
      start({ title: lesson.title, mode: id, words: shuffle(ws), lesson });
    },
  }, name, h('small', {}, note));

  show('lessons', h('div', { class: 'stack' },
    h('div', {},
      h('a', { class: 'muted small', href: `#/lessons/${lesson.view}` }, 'All lessons'),
      h('h1', { lang: lesson.lang }, lesson.title)),
    h('div', { class: 'lesson' },
      h('aside', {},
        bar(list),
        h('h2', {}, 'Learn'),
        h('div', { class: 'modes' }, h('button', {
          class: 'btn main full', type: 'button',
          onclick: () => start({ title: lesson.title, mode: 'learn', words: list, lesson }),
        }, 'Start learning', h('small', {}, `${canSpeak() ? 'See and hear' : 'See'} each word, nothing to answer`))),
        h('h2', {}, 'Test'),
        h('div', { class: 'modes' },
          mode('cards', 'Cards', 'Recall, then check'),
          mode('choice', 'Choice', 'Pick one of four'),
          mode('type', 'Typing', 'Write the German word'),
          mode('article', 'Articles', `der, die, das · ${plural(nouns.length, 'noun')}`, nouns),
          mode('plural', 'Plurals', `Write the plural · ${plural(withPlural.length, 'noun')}`, withPlural)),
        h('div', {}, h('p', { class: 'muted small', style: 'margin-bottom:6px' }, 'Cards and Choice ask in'), sideSwitch())),
      wordList(list))));
}

// ---------- Practice ----------

let session = null;

function start({ title, mode, words: list, lesson }) {
  if (!list.length) return;
  const track = mode === 'article' || mode === 'plural' ? mode : 'meaning';
  session = {
    title, mode, track, lesson, words: list, pos: 0, playing: false,
    queue: list.map(w => ({ w, again: false })), done: 0, missed: new Set(), keys: {}, timer: 0,
  };
  changedAt = performance.now();
  // Rendered inside the tap itself: iPhones only open the keyboard and play sound then.
  if (location.hash === '#/practice') renderPractice(); else go('#/practice');
}

// The next button often appears exactly where the last one was. Ignoring presses for a
// moment stops a double tap from also answering the card that has just appeared.
let changedAt = 0;
const tooSoon = () => performance.now() - changedAt < 250;
document.addEventListener('click', e => {
  if (session && tooSoon()) { e.preventDefault(); e.stopPropagation(); }
}, true);

function leave() {
  clearTimeout(session?.timer);
  synth?.cancel();
  session = null;
  keepAwake(false);
}

// Records the answer, puts missed words back in the queue, and returns a function that undoes it.
function grade(result) {
  const s = session, item = s.queue.shift(), { w } = item, recs = state[s.track];
  const before = recs[w.id];
  recs[w.id] = rate(before, result);
  let retry = null;
  const newlyMissed = result === 'again' && !s.missed.has(w);
  if (result === 'again') {
    s.missed.add(w);
    retry = { w, again: true };
    s.queue.splice(Math.min(5, s.queue.length), 0, retry);
  } else s.done++;
  save();
  return () => {
    if (before) recs[w.id] = before; else delete recs[w.id];
    if (retry) s.queue.splice(s.queue.indexOf(retry), 1); else s.done--;
    if (newlyMissed) s.missed.delete(w);
    s.queue.unshift(item);
    save();
  };
}

function advance() {
  changedAt = performance.now();
  clearTimeout(session.timer);
  synth?.cancel();
  renderPractice();
}

function renderPractice() {
  const s = session;
  if (s.mode === 'learn') return renderLearn();
  if (!s.queue.length) return renderResult();
  s.keys = {};
  const total = s.words.length;
  const body = { cards: cardsStep, choice: choiceStep, type: typeStep, article: articleStep, plural: typeStep }[s.mode];
  body(s.queue[0].w, practiceFrame(() => s.done, total));
}

function practiceFrame(done, total) {
  const fill = h('i'), count = h('span', { class: 'muted' });
  session.progress = () => { fill.style.width = `${100 * done() / total}%`; count.textContent = `${done()} / ${total}`; };
  session.progress();
  const box = h('div', { class: 'practice' },
    h('h1', { class: 'sr' }, session.title),
    h('div', { class: 'practice-top' },
      h('button', { class: 'icon', type: 'button', 'aria-label': 'Stop', onclick: () => history.back() }, icon('close')),
      h('div', { class: 'bar', 'aria-hidden': 'true' }, fill),
      count),
    saveFailed && h('p', { class: 'say bad' }, 'This browser is not saving your progress. Private browsing or full storage can cause this.'));
  show(null, box);
  window.scrollTo(0, 0);
  return box;
}

// ---------- Learn: both sides shown, nothing to answer, nothing scored ----------

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && (!wakeLock || wakeLock.released)) wakeLock = await navigator.wakeLock?.request('screen');
    if (!session?.playing) { await wakeLock?.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}

function renderLearn() {
  const s = session, total = s.words.length;
  clearTimeout(s.timer);
  synth?.cancel();
  if (s.pos >= total) return renderLearned();
  const w = s.words[s.pos], here = s.pos;
  if (!state.seen[w.id]) { state.seen[w.id] = Date.now(); save(); }

  const step = by => { s.pos = Math.max(0, s.pos + by); renderLearn(); };
  const play = on => { s.playing = on; keepAwake(on); renderLearn(); };
  const rule = w.articles.length === 1 && !w.pluralOnly && articleRule(w);

  const box = practiceFrame(() => s.pos + 1, total);
  const card = h('div', { class: 'card swipe' },
    german(w, 'q'), speakButton(w),
    pluralText(w) && h('p', { class: 'muted', lang: w.pluralOnly ? 'en' : 'de' }, pluralText(w)),
    h('div', { class: 'a' }, h('p', { class: 'cs', lang: 'cs' }, w.cs), rule && h('p', { class: 'muted small' }, rule)));
  let from = null;
  card.addEventListener('touchstart', e => { from = e.touches.length === 1 ? e.touches[0] : null; }, { passive: true });
  card.addEventListener('touchend', e => {
    if (!from) return;
    const dx = e.changedTouches[0].clientX - from.clientX, dy = e.changedTouches[0].clientY - from.clientY;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) step(dx < 0 ? 1 : -1);
  });

  const back = h('button', { class: 'btn', type: 'button', disabled: s.pos === 0, onclick: () => step(-1) }, 'Back');
  const next = h('button', { class: 'btn main', type: 'button', onclick: () => step(1) }, s.pos === total - 1 ? 'Finish' : 'Next');
  const player = h('button', { class: 'btn play', type: 'button', onclick: () => play(!s.playing) },
    icon(s.playing ? 'pause' : 'play'), s.playing ? 'Pause' : 'Play hands-free');
  box.append(card, h('div', { class: 'answers two' }, back, next), player);
  (s.playing ? player : next).focus({ preventScroll: true });
  s.keys = { ArrowLeft: () => step(-1), ArrowRight: () => step(1) };

  // Hands-free: move on shortly after the word has been spoken. The longer timer
  // covers devices that have no voice or never report the end of speech.
  const moveOn = delay => {
    if (session !== s || s.pos !== here || !s.playing) return;
    clearTimeout(s.timer);
    s.timer = setTimeout(() => step(1), delay);
  };
  const speaking = state.settings.speak && speak(spoken(w), () => moveOn(2500));
  moveOn(speaking ? 7000 : 4000);
}

function lessonAfter(lesson) {
  if (!lesson) return null;
  const all = flatLessons(lesson.view);
  return all[all.indexOf(lesson) + 1];
}

function renderLearned() {
  const { title, lesson, words: list } = session, next = lessonAfter(lesson);
  session.playing = false;
  session.keys = {};
  keepAwake(false);
  const button = (text, cls, onclick) => h('button', { class: `btn ${cls}`, type: 'button', onclick }, text);
  show(null, h('div', { class: 'result' },
    h('p', { class: 'muted', lang: lesson?.lang }, title),
    h('h1', {}, `You have been through all ${plural(list.length, 'word')}`),
    h('div', { class: 'row' },
      button('Test yourself', 'main', () => start({ title, lesson, mode: state.settings.mode, words: shuffle(list) })),
      button('Go through again', '', () => start({ title, lesson, mode: 'learn', words: list })),
      next && button('Learn next lesson', '', () => start({ title: next.title, lesson: next, mode: 'learn', words: next.words })),
      button('Done', '', () => history.back()))));
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

// ---------- Test ----------

const typeLabel = w => ({ noun: 'noun', verb: 'verb', adjective: 'adjective' })[w.type] || '';
const czechQuestion = w => [
  h('p', { class: 'q', lang: 'cs' }, w.meaning),
  typeLabel(w) && h('p', { class: 'muted' }, typeLabel(w)),
];
const fullAnswer = w => [
  h('p', { class: 'cs', lang: 'cs' }, w.cs),
  pluralText(w) && h('p', { class: 'muted', lang: w.pluralOnly ? 'en' : 'de' }, pluralText(w)),
];
// Shows the number key that presses this button (styled in app.css, hidden on touch screens).
const keyHint = n => ({ 'data-key': n, 'aria-keyshortcuts': String(n) });

const nextButton = () => h('button', { class: 'btn main', type: 'button', onclick: advance }, 'Next');

function cardsStep(w, box) {
  const deFirst = state.settings.first === 'de';
  const card = h('div', { class: 'card' },
    deFirst ? [german(w, 'q'), speakButton(w)] : czechQuestion(w));
  const actions = h('div', { class: 'answers' });
  const answer = result => { grade(result); advance(); };
  const reveal = () => {
    changedAt = performance.now();
    card.append(h('div', { class: 'a' }, deFirst ? null : german(w, 'q'), fullAnswer(w)));
    if (!deFirst) { const b = speakButton(w); if (b) card.append(b); autoSpeak(w); }
    const good = h('button', { class: 'btn main', type: 'button', ...keyHint(2), onclick: () => answer('good') }, 'Knew it');
    actions.className = 'answers three';
    actions.replaceChildren(
      h('button', { class: 'btn', type: 'button', ...keyHint(1), onclick: () => answer('again') }, 'Missed it', h('small', {}, 'again soon')),
      good,
      h('button', { class: 'btn', type: 'button', ...keyHint(3), onclick: () => answer('easy') }, 'Easy', h('small', {}, 'mark as known')));
    const days = rate(state.meaning[w.id], 'good')[1] - dayNumber();
    good.append(h('small', { style: 'color:inherit;opacity:.78' }, `in ${plural(days, 'day')}`));
    session.keys = { 1: () => answer('again'), 2: () => answer('good'), 3: () => answer('easy') };
    good.focus({ preventScroll: true });
  };
  const showButton = h('button', { class: 'btn main', type: 'button', onclick: reveal }, 'Show answer');
  actions.append(showButton);
  box.append(card, actions);
  session.keys = { ' ': reveal, Enter: reveal };
  showButton.focus({ preventScroll: true });
  if (deFirst) autoSpeak(w);
}

// Shared by Choice and Articles: mark the buttons, then move on alone when the answer was right.
function settle(w, right, buttons, chosen, correct, feedback, box) {
  buttons.forEach(b => { b.disabled = true; });
  correct.classList.add('right');
  if (!right) chosen.classList.add('wrong');
  grade(right ? 'good' : 'again');
  changedAt = performance.now();
  session.progress();
  feedback.className = `say ${right ? 'ok' : 'bad'}`;
  const next = nextButton();
  box.append(next);
  session.keys = {};
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest' });
  if (right) session.timer = setTimeout(advance, 1400);
}

function choiceStep(w, box) {
  const deFirst = state.settings.first === 'de';
  const options = choices(w, words);
  const feedback = h('div', { class: 'say', role: 'status' });
  const buttons = options.map((o, i) => h('button', {
    class: 'btn', type: 'button', ...keyHint(i + 1),
    onclick: e => {
      const right = o === w;
      feedback.append(right ? 'Correct' : 'Not quite', h('p', {}, german(w), ' = ', h('span', { lang: 'cs' }, w.cs)));
      settle(w, right, buttons, e.currentTarget, buttons[options.indexOf(w)], feedback, box);
      if (!deFirst) autoSpeak(w);
    },
  }, deFirst ? h('span', { lang: 'cs' }, o.meaning) : german(o)));
  box.append(
    h('div', { class: 'card compact' }, deFirst ? [german(w, 'q'), speakButton(w)] : czechQuestion(w)),
    h('div', { class: 'options' }, buttons), feedback);
  session.keys = Object.fromEntries(buttons.map((b, i) => [i + 1, () => b.click()]));
  if (deFirst) autoSpeak(w);
}

function articleStep(w, box) {
  const feedback = h('div', { class: 'say', role: 'status' });
  const order = ['der', 'die', 'das'];
  const buttons = order.map((a, i) => h('button', {
    class: `btn article ${a}`, type: 'button', lang: 'de', ...keyHint(i + 1),
    onclick: e => {
      const right = a === w.article, rule = articleRule(w);
      feedback.append(right ? 'Correct' : 'Not quite', h('p', {}, german(w), rule && h('span', { class: 'muted' }, `. ${rule}`)));
      settle(w, right, buttons, e.currentTarget, buttons[order.indexOf(w.article)], feedback, box);
      autoSpeak(w);
    },
  }, a));
  box.append(
    h('div', { class: 'card compact' },
      h('p', { class: 'q word', lang: 'de' }, w.de),
      h('p', { class: 'muted', lang: 'cs' }, w.meaning)),
    h('div', { class: 'answers three' }, buttons), feedback);
  session.keys = Object.fromEntries(buttons.map((b, i) => [i + 1, () => b.click()]));
}

// Used for both Typing (the German word) and Plurals.
function typeStep(w, box) {
  const forPlural = session.mode === 'plural';
  const solution = forPlural
    ? h('span', { class: 'word', lang: 'de' }, h('span', { class: 'die' }, 'die'), ` ${w.plurals.join(' / ')}`)
    : german(w);
  const sound = () => { if (state.settings.speak) speak(forPlural ? `die ${w.plurals[0]}` : spoken(w)); };
  const feedback = h('div', { class: 'say', role: 'status' });
  const input = h('input', {
    class: 'field', lang: 'de', 'aria-label': forPlural ? 'Plural' : 'German word',
    placeholder: forPlural ? 'Plural' : w.articles.length ? 'German, with der, die or das' : 'German',
    autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go',
  });
  const insert = c => {
    input.setRangeText(c, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
  };
  const umlauts = h('div', { class: 'umlauts' }, ['ä', 'ö', 'ü', 'ß'].map(c => h('button', {
    class: 'btn', type: 'button', lang: 'de', 'aria-label': `Insert ${c}`,
    onpointerdown: e => e.preventDefault(),      // keeps the phone keyboard open
    onclick: () => insert(c),
  }, c)));
  const buttons = h('div', { class: 'row' },
    h('button', { class: 'btn main', type: 'submit' }, 'Check'),
    h('button', { class: 'btn', type: 'button', onclick: () => finish('skipped') }, 'I don’t know'));

  let answered = false;
  const finish = result => {
    answered = true;
    changedAt = performance.now();
    const right = result === 'right';
    const undo = grade(right ? 'good' : 'again');
    session.progress();
    umlauts.style.display = 'none';
    const said = { right: 'Correct', article: 'Right word, wrong article', wrong: 'Not quite', skipped: 'Here it is' }[result];
    feedback.className = `say ${right ? 'ok' : 'bad'}`;
    feedback.replaceChildren(said, h('p', {}, solution, ' = ', h('span', { lang: 'cs' }, w.cs),
      !forPlural && pluralText(w) && h('span', { class: 'muted' }, ` (${pluralText(w)})`)));
    const next = nextButton();
    buttons.replaceChildren(next, ...(result === 'wrong' || result === 'article'
      ? [h('button', { class: 'btn', type: 'button', onclick: () => { undo(); grade('good'); advance(); } }, 'Count as correct')] : []));
    // Focus stays in the field, so a phone keyboard does not close and reopen for every word.
    input.focus({ preventScroll: true });
    buttons.scrollIntoView({ block: 'nearest' });
    sound();
  };
  const form = h('form', {
    class: 'answers',
    onsubmit: e => {
      e.preventDefault();
      if (answered) { if (!tooSoon()) advance(); return; }
      if (!input.value.trim()) return input.focus();
      const { result, other } = forPlural ? checkPlural(w, input.value) : checkGerman(w, input.value, words);
      if (result !== 'synonym') return finish(result);
      feedback.className = 'say';
      feedback.replaceChildren('Close', h('p', {}, german(other), ' fits too, but this card wants another word.'));
      input.select();
    },
  }, input, umlauts, feedback, buttons);

  box.append(h('div', { class: 'card compact' },
    forPlural
      ? [h('span', { class: 'q word', lang: 'de' }, articleEl(w), w.de), h('p', { class: 'muted', lang: 'cs' }, w.meaning)]
      : czechQuestion(w)), form);
  input.focus({ preventScroll: true });
}

function renderResult() {
  const s = session, total = s.words.length, right = total - s.missed.size;
  s.keys = {};
  const missed = [...s.missed], next = lessonAfter(s.lesson);
  const nextBtn = next && h('button', {
    class: `btn ${missed.length ? '' : 'main'}`, type: 'button', onclick: () => go(next.href, true),
  }, 'Next lesson');
  const done = h('button', { class: `btn ${missed.length || next ? '' : 'main'}`, type: 'button', onclick: () => history.back() }, 'Done');
  show(null, h('div', { class: 'result' },
    h('p', { class: 'muted', lang: s.lesson?.lang }, s.title),
    h('h1', {}, right === total ? `All ${total} right first time` : `${right} of ${total} right first time`),
    h('div', { class: 'row' },
      missed.length > 0 && h('button', { class: 'btn main', type: 'button', onclick: () => start({ title: s.title, mode: s.mode, lesson: s.lesson, words: shuffle(missed) }) }, `Repeat ${plural(missed.length, 'missed word')}`),
      nextBtn, done),
    missed.length > 0 && wordList(missed)));
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

document.addEventListener('keydown', e => {
  if (!session || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.repeat) {                                   // a held key must not race through cards
    if (e.key === 'Enter') e.preventDefault();
    return;
  }
  if (e.key === 'Escape') return history.back();
  if (e.target.closest?.('input') || (e.target.closest?.('button') && (e.key === ' ' || e.key === 'Enter'))) return;
  const act = session.keys[e.key];
  if (act) { e.preventDefault(); if (!tooSoon()) act(); }
});

// ---------- Settings ----------

async function saveFile() {
  const text = JSON.stringify({ app: 'wortschatz', version: 1, seen: state.seen, ...Object.fromEntries(TRACKS.map(t => [t, state[t]])) });
  const file = new File([text], `wortschatz-progress-${new Date().toLocaleDateString('sv')}.txt`, { type: 'text/plain' });
  // Phones get the share sheet, which is the easy way to pass a file to another device.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { return await navigator.share({ files: [file] }); } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function loadFile(file, report) {
  try {
    const data = JSON.parse(await file.text());
    if (data?.app !== 'wortschatz') throw new Error();
    const count = () => words.filter(w => statusOf(w) !== 'new').length, before = count();
    for (const t of TRACKS) state[t] = mergeRecords(state[t], data[t]);
    state.seen = mergeSeen(state.seen, data.seen);
    save();
    report(`Progress combined. ${plural(count() - before, 'word')} added to this device; for the rest, the latest answer was kept.`);
  } catch {
    report('That file is not a Wortschatz progress file. Nothing was changed.');
  }
}

function renderSettings() {
  const { settings } = state;
  const report = h('p', { role: 'status', class: 'muted' });
  const picker = h('input', {
    type: 'file', accept: '.txt,.json,text/plain,application/json', hidden: true,
    onchange: e => { const [f] = e.target.files; if (f) loadFile(f, t => { report.textContent = t; }); e.target.value = ''; },
  });
  const erase = h('button', {
    class: 'btn danger', type: 'button',
    onclick: () => {
      if (!confirm('Erase all progress on this device? This cannot be undone.')) return;
      for (const t of TRACKS) state[t] = {};
      state.seen = {};
      save();
      report.textContent = 'Progress on this device was erased.';
    },
  }, 'Erase progress');

  show('settings', h('div', { class: 'settings' },
    h('h1', {}, 'Settings'),
    h('section', {}, h('h2', {}, 'Cards and Choice ask in'), sideSwitch()),
    h('section', {}, h('h2', {}, 'Words per test on the Today page'),
      segmented('Words per test', [10, 20, 40].map(n => [n, String(n)]), settings.size, v => set('size', v))),
    h('section', {}, h('h2', {}, 'Pronunciation'),
      canSpeak()
        ? h('label', { class: 'check' },
          h('input', { type: 'checkbox', ...(settings.speak && { checked: true }), onchange: e => set('speak', e.target.checked) }),
          'Say German words aloud automatically')
        : h('p', { class: 'muted' }, 'This device has no German voice. Add German in its language or text-to-speech settings, then reopen the app.')),
    h('section', {}, h('h2', {}, 'Your progress'),
      h('p', { class: 'muted' }, 'Progress is kept on this device. To continue on another one, save a file here and load it there. Loading combines both, so nothing is lost.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'button', onclick: saveFile }, 'Save progress file'),
        h('button', { class: 'btn', type: 'button', onclick: () => picker.click() }, 'Load progress file'),
        erase),
      picker, report)));
}

// ---------- Navigation ----------

function go(hash, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', hash);
  current = hash;
  route();
  window.scrollTo(0, 0);
}

let lastHash = null;
function route() {
  const hash = location.hash || '#/';
  const [page, a, b, c] = hash.slice(2).split('/');
  if (page === 'practice') {
    if (session) return renderPractice();
    return go('#/', true);
  }
  leave();
  if (page === 'lessons') renderLessons(a);
  else if (page === 'lesson') {
    const lesson = views.find(v => v.id === a)?.groups[b]?.lessons[c];
    if (!lesson) return go('#/lessons/frequency', true);
    renderLesson(lesson);
  } else if (page === 'settings') renderSettings();
  else renderToday();
  if (lastHash !== null && lastHash !== hash) main.focus({ preventScroll: true });
  lastHash = hash;
}

// Remember where each page was scrolled to, so Back returns to the same lesson in a long list.
const scrolls = new Map();
let current = location.hash;
addEventListener('scroll', () => { if (current === location.hash) scrolls.set(current, scrollY); }, { passive: true });
history.scrollRestoration = 'manual';
addEventListener('hashchange', () => {
  route();
  current = location.hash;
  window.scrollTo(0, current.startsWith('#/practice') ? 0 : scrolls.get(current) || 0);
});
addEventListener('storage', e => {
  if (e.key !== KEY) return;
  state = load();
  if (!session) route();
});
// An installed app can stay open for days; refresh what is due when it comes back.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && session?.playing) keepAwake(true);   // the system drops it in the background
  if (!document.hidden && !session && words.length && !/^#\/(lessons|settings)/.test(location.hash)) route();
});

async function readWordList() {
  if (location.protocol !== 'file:') {
    const r = await fetch('words.csv');
    if (!r.ok) throw new Error(`words.csv could not be loaded (${r.status}).`);
    return decode(await r.arrayBuffer());
  }
  // Opened straight from the folder: browsers do not let the page read words.csv,
  // but they do run a script, so a copy of the list is kept in words-offline.js.
  await new Promise((done, fail) => document.head.append(h('script', {
    src: 'words-offline.js', onload: done,
    onerror: () => fail(new Error('words-offline.js is missing from the app folder.')),
  })));
  return window.WORDS_CSV;
}

async function boot() {
  try {
    words = buildWords(parseCsv(await readWordList()));
    if (!words.length) throw new Error('words.csv has no words in it.');
  } catch (e) {
    main.replaceChildren(h('div', { class: 'stack' }, h('h1', {}, 'The word list did not load'), h('p', {}, e.message)));
    return;
  }
  views = buildViews(words);
  for (const v of views) v.groups.forEach((g, gi) => g.lessons.forEach((l, li) => {
    l.href = `#/lesson/${v.id}/${gi}/${li}`;
    l.view = v.id;
    l.lang ??= g.lang;
  }));
  route();
  navigator.storage?.persist?.();
}

main.removeAttribute('data-loading');
boot();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
