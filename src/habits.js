/** @typedef {import('./history.js').Entry} Entry */

const DAY = 24 * 60 * 60 * 1000;
const HALF_LIFE = 30 * DAY;
const SAME_SITTING = 30 * 60 * 1000;

// The parts of a prompt that change between uses. Order matters: a URL contains slashes and digits.
const VARIABLES = [
  ['url', /https?:\/\/[^\s"'<>)]+/gu],
  ['text', /"[^"\n]+"|`[^`\n]+`|“[^”\n]+”/gu],
  // Match a drive or UNC path before the filename alone can become a placeholder.
  ['path', /(?<![\p{L}\p{N}_/\\])(?:[A-Za-z]:[\\/]|\\\\[\p{L}\p{N}_.-]+\\)[\p{L}\p{M}\p{N}_.@/\\-]+(?<![.@])/gu],
  // Needs a leading slash, two slashes or a file extension, so that "and/or" stays text.
  ['path', /(?<![\p{L}\p{N}/])(?:(?:~|\.{1,2})?\/(?:[\w.@-]+\/)*[\w.@-]*\w|(?:[\w.@-]+\/){2,}[\w.@-]*\w|(?:[\w.@-]+\/)?[\w-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|cs|cpp|c|h|css|html|json|ya?ml|toml|md|sql|sh)\b)/gu],
  // Match whole versions before numbers, but leave four-part addresses alone.
  ['version', /(?<![\p{L}\p{N}]|\d\.)\d+\.\d+\.\d+(?![\p{L}\p{N}]|\.\d)/gu],
  ['date', /(?<![\p{L}\p{N}])\d{4}-\d{2}-\d{2}(?![\p{L}\p{N}])/gu],
  ['number', /(?<![\p{L}\p{N}])\d+(?![\p{L}\p{N}])/gu],
];

// Words that don't change what is asked. English and Turkish.
const FILLER = new Set([
  'please', 'pls', 'hey', 'hi', 'ok', 'okay', 'now', 'just', 'can', 'could', 'you', 'the', 'a', 'an',
  'lütfen', 'şimdi', 'tamam', 'hadi', 'knk', 'kanka', 'bi', 'bir',
]);

/** Replaces the changing parts with {placeholders}: "review PR 12" → "review PR {number}" */
export function toTemplate(text) {
  let template = text.trim();
  for (const [name, pattern] of VARIABLES) {
    // Skip what an earlier pattern already replaced.
    template = template.replace(/\{\w+\}|[^{]+|\{/g, (part) =>
      /^\{\w+\}$/.test(part) ? part : part.replace(pattern, `{${name}}`),
    );
  }
  const seen = {};
  return template.replace(/\{(url|text|path|version|date|number)\}/g, (_, name) => {
    seen[name] = (seen[name] ?? 0) + 1;
    return seen[name] === 1 ? `{${name}}` : `{${name}${seen[name]}}`;
  });
}

/** Names of the placeholders in a template. */
export function variablesOf(template) {
  return [...new Set([...template.matchAll(/\{([a-z]+\d*)\}/g)].map((match) => match[1]))];
}

/** Fills placeholders; one without a value stays visible. */
export function fillTemplate(template, values = {}) {
  return template.replace(/\{([a-z]+\d*)\}/g, (whole, name) =>
    Object.hasOwn(values, name) && values[name] !== undefined ? values[name] : whole,
  );
}

// Lowercasing Turkish capital İ adds a combining dot; fold it without changing dotless ı.
const foldCase = (text) => text.normalize('NFKC').toLowerCase().replace(/i\u0307/g, 'i');
const tokenize = (text) => text.match(/\{\w+\}|[\p{L}\p{M}\p{N}]+/gu) ?? [];
const wordsOf = (text) => tokenize(foldCase(text));

/** Two prompts with the same key are the same habit. Empty when the prompt is too short to be one. */
export function keyOf(text) {
  // The Turkish accusative ending depends on the number (12'yi, 15'i).
  // Ignore it only in the grouping key, keeping the displayed template intact.
  const template = foldCase(toTemplate(text));
  const words = tokenize(template.replace(/(\{number\d*\})['’]y?[ıiuü](?![\p{L}\p{M}\p{N}_])/gu, '$1'));
  // One-word replies such as "yes" or "continue" aren't worth suggesting.
  if (words.length < 2) return '';
  return words
    .filter((word) => !FILLER.has(word))
    .map((word) => (word.length >= 4 && /[^s]s$/.test(word) ? word.slice(0, -1) : word))
    .join(' ');
}

const mostCommon = (counts) => [...counts].sort((a, b) => b[1] - a[1])[0][0];
const increment = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

/**
 * Finds the prompts a person keeps repeating.
 * @param {Entry[]} entries
 */
export function findHabits(entries, { minUses = 3, now = Date.now() } = {}) {
  const groups = new Map();
  const lastIn = new Map();
  for (const entry of [...entries].sort((a, b) => a.time - b.time)) {
    const id = keyOf(entry.text);
    const place = entry.session ?? entry.project ?? '';
    const previous = lastIn.get(place);
    lastIn.set(place, { id, time: entry.time });
    if (!id) continue;

    let group = groups.get(id);
    if (!group) {
      group = { templates: new Map(), projects: new Map(), after: new Map(), uses: 0, lastUsed: 0, strength: 0 };
      groups.set(id, group);
    }
    group.uses += 1;
    group.lastUsed = entry.time;
    // A use counts half as much after a month.
    group.strength += 0.5 ** (Math.max(0, now - entry.time) / HALF_LIFE);
    increment(group.templates, toTemplate(entry.text));
    if (entry.project) increment(group.projects, entry.project);
    if (previous?.id && previous.id !== id && entry.time - previous.time <= SAME_SITTING) {
      increment(group.after, previous.id);
    }
  }

  return [...groups]
    .filter(([, group]) => group.uses >= minUses)
    .map(([id, { templates, ...group }]) => ({ id, text: mostCommon(templates), ...group }))
    .sort((a, b) => b.strength - a.strength);
}

/**
 * Picks the habits that fit the moment.
 * @param {ReturnType<typeof findHabits>} habits
 * @param {{ draft?: string, after?: string, project?: string, limit?: number }} [context]
 */
export function suggest(habits, { draft = '', after = '', project, limit = 5 } = {}) {
  const typed = wordsOf(draft).filter((word) => !FILLER.has(word));
  const previous = after ? keyOf(after) : '';
  const usesOf = new Map(habits.map((habit) => [habit.id, habit.uses]));

  return habits
    .filter((habit) => habit.id !== previous)
    .filter((habit) => {
      const words = wordsOf(habit.text);
      return typed.every((part) => words.some((word) => word.startsWith(part)));
    })
    .map((habit) => {
      const followed = previous ? (habit.after.get(previous) ?? 0) : 0;
      const here = project ? (habit.projects.get(project) ?? 0) : 0;
      // One coincidence shouldn't outrank an established habit.
      const followRate = followed >= 2 ? Math.min(1, followed / (usesOf.get(previous) ?? followed)) : 0;
      return {
        text: habit.text,
        uses: habit.uses,
        score: habit.strength * (1 + here / habit.uses) * (1 + 9 * followRate),
        reason: followRate
          ? `followed that prompt ${followed} times`
          : here
            ? `used ${habit.uses} times, ${here} in this project`
            : `used ${habit.uses} times`,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
