import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillTemplate, findHabits, keyOf, suggest, toTemplate, variablesOf } from '../src/index.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.UTC(2026, 11, 28);

/** Repeats a run of prompts, one minute apart, once a day. */
const daily = (texts, days, extra = {}) =>
  Array.from({ length: days }, (_, day) =>
    texts.map((text, index) => ({ text, time: NOW - (day + 1) * DAY + index * MINUTE, session: `s${day}`, ...extra })),
  ).flat();

const habitsOf = (entries) => findHabits(entries, { now: NOW });

test('toTemplate replaces the parts that change', () => {
  assert.equal(toTemplate('review PR 12'), 'review PR {number}');
  assert.equal(toTemplate('summarize https://example.com/a/1?b=2'), 'summarize {url}');
  assert.equal(toTemplate('add tests for src/lib/date.ts'), 'add tests for {path}');
  assert.equal(toTemplate('explain utils.py'), 'explain {path}');
  assert.equal(toTemplate('open ./notes and ~/work/app and lib/date.ts'), 'open {path} and {path2} and {path3}');
  assert.equal(toTemplate('rename "foo" to "bar"'), 'rename {text} to {text2}');
  assert.equal(toTemplate('compare 1 and 2'), 'compare {number} and {number2}');
});

test('a version or date takes one argument', () => {
  assert.equal(toTemplate('bump to 1.2.3'), 'bump to {version}');
  assert.equal(toTemplate('summarize 2026-12-28'), 'summarize {date}');
  const template = toTemplate('compare 1.2.3 on 2026-01-02 with 10.12.30 on 2026-12-28.');
  assert.deepEqual(variablesOf(template), ['version', 'date', 'version2', 'date2']);
  assert.equal(
    fillTemplate(template, { version: '3.0.0', date: '2026-03-04', version2: '3.1.0', date2: '2026-04-05' }),
    'compare 3.0.0 on 2026-03-04 with 3.1.0 on 2026-04-05.',
  );
});

test('dates and versions respect other variables and dotted addresses', () => {
  assert.equal(
    toTemplate('PR 7 for 1.2.3 in /docs/2026-12-28.md at https://example.org/1.2.3 "2026-12-28"'),
    'PR {number} for {version} in {path} at {url} {text}',
  );
  assert.equal(toTemplate('check 192.0.2.1'), 'check {number}.{number2}.{number3}.{number4}');
});

test('toTemplate leaves ordinary text alone', () => {
  for (const text of ['use the and/or', 'move to v2 and python3', "don't stop", 'e.g. this one']) {
    assert.equal(toTemplate(text), text);
  }
});

test('variablesOf and fillTemplate', () => {
  assert.deepEqual(variablesOf('rename {text} to {text2} in {text}'), ['text', 'text2']);
  assert.equal(fillTemplate('fix {path} line {number}', { path: 'a.js' }), 'fix a.js line {number}');
  assert.equal(fillTemplate('{text}', { text: '$& {number}' }), '$& {number}');
});

test('keyOf joins wordings that ask for the same thing', () => {
  assert.equal(keyOf('Run the tests!'), keyOf('please run test'));
  assert.equal(keyOf('fix issue 4'), keyOf('Fix issue 19.'));
  assert.equal(keyOf('testleri çalıştır'), keyOf('knk testleri çalıştır lütfen'));
});

test('keyOf keeps opposites apart', () => {
  assert.notEqual(keyOf('enable dark mode'), keyOf('disable dark mode'));
  assert.notEqual(keyOf('commit and push'), keyOf("commit but don't push"));
});

test('findHabits needs three uses, and ignores one-word replies', () => {
  const habits = habitsOf([...daily(['run the tests', 'yes'], 3), ...daily(['write a poem'], 2)]);
  assert.deepEqual(habits.map((habit) => habit.text), ['run the tests']);
  assert.equal(habits[0].uses, 3);
});

test('findHabits shows the most common wording', () => {
  const habits = habitsOf([...daily(['run the tests'], 2), ...daily(['Run tests'], 3)]);
  assert.equal(habits[0].text, 'Run tests');
  assert.equal(habits[0].uses, 5);
});

test('recent habits rank above old ones', () => {
  const old = daily(['deploy to staging'], 5).map((entry) => ({ ...entry, time: entry.time - 200 * DAY }));
  assert.equal(habitsOf([...old, ...daily(['run the tests'], 3)])[0].text, 'run the tests');
});

test('suggest completes a draft', () => {
  const habits = habitsOf(daily(['run the tests', 'review this diff'], 4));
  assert.deepEqual(suggest(habits, { draft: 'rev' }).map((s) => s.text), ['review this diff']);
  assert.deepEqual(suggest(habits, { draft: 'please rev' }).map((s) => s.text), ['review this diff']);
  assert.deepEqual(suggest(habits, { draft: 'xyz' }), []);
});

test('suggest puts what usually comes next first', () => {
  const habits = habitsOf([...daily(['run the tests', 'commit and push'], 4), ...daily(['explain this file'], 12, { session: 'x' })]);
  assert.equal(suggest(habits)[0].text, 'explain this file');
  const [next] = suggest(habits, { after: 'Run tests' });
  assert.equal(next.text, 'commit and push');
  assert.equal(next.reason, 'followed that prompt 4 times');
  assert.ok(!suggest(habits, { after: 'Run tests' }).some((s) => s.text === 'run the tests'));
});

test('suggest prefers habits of the current project', () => {
  const habits = habitsOf([...daily(['run the tests'], 5, { project: '/a' }), ...daily(['build the docs'], 4, { project: '/b' })]);
  assert.equal(suggest(habits, { project: '/b' })[0].text, 'build the docs');
  assert.equal(suggest(habits, { limit: 1 }).length, 1);
});

test('stays fast on a long history', () => {
  const entries = Array.from({ length: 50_000 }, (_, i) => ({ text: `prompt about topic${i % 9000} in detail`, time: NOW - i * MINUTE }));
  const start = performance.now();
  assert.equal(habitsOf(entries).length, 9000);
  assert.ok(performance.now() - start < 5000);
});
