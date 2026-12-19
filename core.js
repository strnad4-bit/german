// Data and learning logic. Nothing in here touches the page.
// A plain script rather than a module, so that index.html also works when opened straight from the folder.
window.Core = (() => {
  'use strict';

  // ---------- Reading the word list ----------

  // Excel on a Czech PC may save as windows-1250 instead of UTF-8, so accept both.
  function decode(buffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      return new TextDecoder('windows-1250').decode(buffer);
    }
  }

  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const header = text.slice(0, text.search(/[\r\n]|$/));
    const sep = [',', ';', '\t'].sort((a, b) => header.split(b).length - header.split(a).length)[0];
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c !== '"') cell += c;
        else if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }

    const names = (rows.shift() || []).map(n => n.trim().toLowerCase());
    for (const need of ['nemcina', 'cesky']) {
      if (!names.includes(need)) throw new Error(`words.csv has no "${need}" column.`);
    }
    return rows.map(r => Object.fromEntries(names.map((n, i) => [n, (r[i] || '').trim().normalize('NFC')])));
  }

  // The Czech column sometimes contains the German word itself, for example
  // "vina; Schulden = dluhy". This returns the part that is safe to show as a question.
  function plainMeaning(cs, de) {
    const head = de.toLowerCase();
    const text = cs.replace(/\s*\(([^)]*)\)/g, (all, inner) => {
      const tokens = inner.toLowerCase().match(/[\p{L}-]+/gu) || [];
      return inner.includes('=') || tokens.includes(head) ? '' : all;
    });
    const parts = text.split(';').map(p => p.trim()).filter(Boolean);
    const main = parts.filter(p => !p.includes('='));
    if (main.length) return main.join('; ');
    return parts.map(p => p.split('=').pop().trim()).join('; ') || cs;
  }

  const meaningParts = s =>
    s.replace(/\([^)]*\)/g, '').toLowerCase().split(/[;,]/).map(p => p.trim()).filter(Boolean);

  // The list has no word-type column. Articles identify nouns; the Czech infinitive
  // (-t, -ci) and adjective (-ý, -í) endings identify most of the rest.
  function wordType(de, article, meaning) {
    if (article || /^\p{Lu}/u.test(de)) return 'noun';
    if (de.includes(' ')) return 'other';
    const parts = meaningParts(meaning).map(p => p.split(/\s+/));
    if (/(en|ern|eln|sein|tun)$/.test(de) && parts.some(p => p.slice(0, 2).some(t => /(t|ci)$/.test(t)))) return 'verb';
    const first = parts[0]?.[0] || '';
    if (/[ýí]$/.test(first) && !['nyní', 'pozítří'].includes(first)) return 'adjective';
    return 'other';
  }

  function buildWords(rows) {
    const byId = new Map();
    for (const r of rows) {
      if (!r.nemcina || !r.cesky) continue;
      const article = (r.clen || '').toLowerCase();
      const id = `${article}|${r.nemcina}`;
      const rank = /^\d+$/.test(r.poradi || '') ? Number(r.poradi) : null;
      const known = byId.get(id);
      if (known) {                       // same word listed under a second topic
        if (rank === null) known.topics.push(r.sekce || 'Other');
        else known.rank ??= rank;
        continue;
      }
      const raw = r.mnozne_cislo || '';
      const meaning = plainMeaning(r.cesky, r.nemcina);
      byId.set(id, {
        id, rank, article, index: byId.size,
        de: r.nemcina,
        cs: r.cesky,
        meaning,
        articles: article.split('/').filter(Boolean),
        pluralOnly: raw === '(pl.)',
        plurals: /^[–-]?$|^\(/.test(raw) ? [] : raw.split('/').map(p => p.trim()),
        type: wordType(r.nemcina, article, meaning),
        topics: rank === null ? [r.sekce || 'Other'] : [],
        keys: new Set(meaningParts(meaning)),
      });
    }
    return [...byId.values()];
  }

  // ---------- Splitting into lessons ----------

  // Even parts of about 20, so there is never a leftover lesson with two words in it.
  function chunk(list, size = 20) {
    const n = Math.max(1, Math.round(list.length / size));
    return Array.from({ length: n }, (_, i) =>
      list.slice(Math.round(i * list.length / n), Math.round((i + 1) * list.length / n)));
  }

  const collator = new Intl.Collator('de');

  function buildViews(words) {
    const ranked = words.filter(w => w.rank !== null).sort((a, b) => a.rank - b.rank);
    const span = list => `${list[0].rank}–${list.at(-1).rank}`;
    const numbered = (name, list) => {
      const parts = chunk(list);
      return parts.map((ws, i) => ({
        label: parts.length > 1 ? `Part ${i + 1}` : `All ${ws.length}`,
        title: parts.length > 1 ? `${name}, part ${i + 1}` : name,
        words: ws,
      }));
    };

    const frequency = [];
    for (let i = 0; i < ranked.length; i += 100) {
      const block = ranked.slice(i, i + 100);
      frequency.push({
        name: `Words ${span(block)}`,
        lessons: chunk(block).map(ws => ({ label: span(ws), title: `Words ${span(ws)}`, words: ws })),
      });
    }

    const topics = new Map();
    for (const w of words) for (const t of w.topics) {
      if (!topics.has(t)) topics.set(t, []);
      topics.get(t).push(w);
    }
    const topicGroups = [...topics].map(([full, list]) => {
      const name = full.includes(':') ? full.slice(full.indexOf(':') + 1).trim() : full;
      return { name, lang: 'cs', lessons: numbered(name, list) };
    });

    const types = [
      ['der nouns', w => w.articles.includes('der'), 'der'],
      ['die nouns', w => w.articles.includes('die') && !w.articles.includes('der'), 'die'],
      ['das nouns', w => w.articles.includes('das'), 'das'],
      ['Verbs', w => w.type === 'verb'],
      ['Adjectives', w => w.type === 'adjective'],
      ['Adverbs, numbers and other words', w => w.type === 'other' || (w.type === 'noun' && !w.article)],
    ].map(([name, test, article]) => ({ name, article, list: words.filter(test) }))
      .filter(g => g.list.length)
      .map(g => ({ name: g.name, article: g.article, lessons: numbered(g.name, g.list) }));

    const letters = new Map();
    for (const w of [...words].sort((a, b) => collator.compare(a.de, b.de))) {
      const letter = w.de[0].normalize('NFD')[0].toUpperCase();   // Ä sorts under A
      if (!letters.has(letter)) letters.set(letter, []);
      letters.get(letter).push(w);
    }
    const alphabet = [...letters].map(([letter, list]) => ({
      name: letter,
      lessons: chunk(list).map(ws => {
        const label = ws.length > 1 ? `${ws[0].de} – ${ws.at(-1).de}` : ws[0].de;
        return { label, title: label, words: ws, lang: 'de' };
      }),
    }));

    return [
      { id: 'frequency', name: 'Frequency', groups: frequency },
      { id: 'topics', name: 'Topics', groups: topicGroups },
      { id: 'types', name: 'Word type', groups: types },
      { id: 'az', name: 'A–Z', groups: alphabet },
    ].filter(v => v.groups.length);
  }

  // ---------- Spaced repetition ----------
  // A record is [box, due day, times missed, last change in ms].

  const DAYS = [0, 1, 3, 7, 16, 35, 90];
  const KNOWN_BOX = 4;

  const dayNumber = (t = Date.now()) =>
    Math.floor((t - new Date(t).getTimezoneOffset() * 60000) / 864e5);

  function rate(rec, result, today = dayNumber(), now = Date.now()) {
    const to = (box, missed) => [box, today + DAYS[box], missed, now];
    const easy = result === 'easy';
    if (result === 'again') return to(0, (rec?.[2] || 0) + 1);
    if (!rec) return to(easy ? KNOWN_BOX : 2, 0);
    const [box, due, missed] = rec;
    if (easy && box < KNOWN_BOX) return to(KNOWN_BOX, missed);
    // Repeating a word before it is due is fine practice but proves nothing new.
    if (due > today) return [box, due, missed, now];
    return to(Math.min(DAYS.length - 1, box + (easy ? 2 : 1)), missed);
  }

  // "seen" means looked at in Learn mode but not tested yet.
  const status = (rec, seen) =>
    rec ? (rec[0] >= KNOWN_BOX ? 'known' : 'learning') : seen ? 'seen' : 'new';
  const isDue = (rec, today = dayNumber()) => !!rec && rec[1] <= today;
  const oftenMissed = rec => !!rec && rec[2] >= 3 && rec[0] < KNOWN_BOX;

  // Overdue words first, then new ones in list order, then whatever comes due soonest.
  function pick(words, recs, n, today = dayNumber()) {
    const due = [], fresh = [], later = [];
    for (const w of words) {
      const r = recs[w.id];
      (!r ? fresh : isDue(r, today) ? due : later).push(w);
    }
    const byDue = (a, b) => recs[a.id][1] - recs[b.id][1];
    return [...due.sort(byDue), ...fresh, ...later.sort(byDue)].slice(0, n);
  }

  // Two devices' progress combined: the most recent answer for each word wins.
  function mergeRecords(mine, theirs) {
    const out = { ...mine };
    for (const [id, r] of Object.entries(theirs || {})) {
      const valid = Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && DAYS[r[0]] !== undefined;
      if (valid && (!out[id] || r[3] > out[id][3])) out[id] = r;
    }
    return out;
  }

  function mergeSeen(mine, theirs) {
    const out = { ...mine };
    for (const [id, t] of Object.entries(theirs || {})) if (Number.isFinite(t)) out[id] = Math.max(t, out[id] || 0);
    return out;
  }

  // ---------- Questions and answers ----------

  function shuffle(list) {
    const a = [...list];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // "Tschüß", "tschuess" and "Tschüss" all count as the same spelling.
  const fold = s => s.normalize('NFC').toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[\s.,!?…'’-]+/g, '');

  const shareMeaning = (a, b) => [...a.keys].some(k => b.keys.has(k));

  // Returns { result: 'right' | 'article' | 'synonym' | 'wrong', other? }
  function checkGerman(word, input, words) {
    const m = input.trim().match(/^(der|die|das)\s+(.+)$/i);
    const given = word.article && m ? m[1].toLowerCase() : '';
    const body = given ? m[2] : input;
    if (fold(body) === fold(word.de)) {
      return { result: given && !word.articles.includes(given) ? 'article' : 'right' };
    }
    const bare = fold(m ? m[2] : input);
    const other = words.find(w => w !== word && fold(w.de) === bare && shareMeaning(w, word));
    return other ? { result: 'synonym', other } : { result: 'wrong' };
  }

  function checkPlural(word, input) {
    const bare = fold(input.trim().replace(/^die\s+/i, ''));
    return { result: word.plurals.some(p => fold(p) === bare) ? 'right' : 'wrong' };
  }

  // Wrong options of the same word type and similar frequency, never a second right answer.
  function choices(word, words, count = 4) {
    const fits = w => w !== word && !shareMeaning(w, word) && fold(w.de) !== fold(word.de);
    let pool = words.filter(w => w.type === word.type && fits(w));
    if (pool.length < count - 1) pool = words.filter(fits);
    pool.sort((a, b) => Math.abs(a.index - word.index) - Math.abs(b.index - word.index));
    const out = [word];
    for (const w of shuffle(pool.slice(0, 120))) {
      if (out.length === count) break;
      if (!out.some(o => shareMeaning(o, w) || fold(o.de) === fold(w.de))) out.push(w);
    }
    return shuffle(out);
  }

  // A rule of thumb that explains the article, shown only when it holds for this word.
  const ENDINGS = [
    ['die', ['ung', 'heit', 'keit', 'schaft', 'tät', 'ion', 'enz', 'ik', 'ei']],
    ['das', ['chen', 'lein', 'ment']],
    ['der', ['ismus', 'ling', 'ig', 'or']],
    ['die', ['e']],
    ['der', ['er']],
  ];
  function articleRule(word) {
    for (const [article, ends] of ENDINGS) {
      const end = ends.find(e => word.de.length > e.length + 1 && word.de.endsWith(e));
      if (end) return word.article === article ? `Most nouns ending in -${end} are ${article}.` : '';
    }
    return '';
  }

  return {
    decode,
    parseCsv,
    plainMeaning,
    wordType,
    buildWords,
    buildViews,
    KNOWN_BOX,
    dayNumber,
    rate,
    status,
    isDue,
    oftenMissed,
    pick,
    mergeRecords,
    mergeSeen,
    shuffle,
    fold,
    checkGerman,
    checkPlural,
    choices,
    articleRule,
  };
})();
