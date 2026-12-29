import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../src/store.js';

/** Gives each test its own folder, with an optional store file in it. */
async function setUp(t, content) {
  const folder = await mkdtemp(join(tmpdir(), 'prompt-habits-store-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const path = join(folder, 'store.json');
  if (content !== undefined) await writeFile(path, content);
  return { folder, path };
}

for (const content of ['{"saved": {"a"', '', 'null', '[1]', '{"saved": []}', '{"hidden": "x"}']) {
  test(`sets a damaged file aside: ${JSON.stringify(content)}`, async (t) => {
    const { folder, path } = await setUp(t, content);
    const store = await openStore(path);
    assert.deepEqual(store.saved, []);
    await store.save('new', 'run the tests');

    const bad = (await readdir(folder)).filter((name) => name.endsWith('.bad'));
    assert.equal(bad.length, 1);
    assert.equal(await readFile(join(folder, bad[0]), 'utf8'), content);
    assert.match(console.error.mock.calls[0].arguments[0], /damaged/);
    assert.deepEqual((await openStore(path)).saved, [{ name: 'new', text: 'run the tests' }]);
  });
}

test('a habit hidden before dates and versions became single arguments stays hidden until saved', async (t) => {
  const hidden = ['deploy {number} {number2} {number3} on {number4} {number5} {number6} to cluster {number7}'];
  const { path } = await setUp(t, JSON.stringify({ hidden }));
  const store = await openStore(path);
  const text = 'deploy {version} on {date} to cluster {number}';
  assert.ok(store.isHidden(text));
  await store.save('deploy', text);
  assert.ok(!(await openStore(path)).isHidden('deploy 1.2.3 on 2026-12-28 to cluster 2'));
});

test('a hidden Turkish number ending stays hidden when the common wording changes', async (t) => {
  const hidden = ['pr {number} yi incele', 'pr {number} yine incele'];
  const { path } = await setUp(t, JSON.stringify({ hidden }));
  const store = await openStore(path);
  assert.ok(store.isHidden("PR {number}'i incele"));
  await store.save('review', "PR {number}'i incele");
  const reopened = await openStore(path);
  assert.ok(!reopened.isHidden("PR 12'yi incele"));
  assert.ok(reopened.isHidden('PR 12 yine incele'));
});

test('a separate word after a number does not hide a prompt without it', async (t) => {
  const { path } = await setUp(t);
  const store = await openStore(path);
  await store.hide('in step 1 I check');
  assert.ok(!store.isHidden('in step 1 check'));
  await store.save('check', 'in step 1 check');
  assert.ok(store.isHidden('in step 1 I check'));
});

test('keeps changes made by another client', async (t) => {
  const { path } = await setUp(t);
  const [first, second] = [await openStore(path), await openStore(path)];
  await first.save('one', 'run the tests');
  await second.save('two', 'commit and push');
  await first.hide('write a poem');
  await second.hide('one');

  const store = await openStore(path);
  assert.deepEqual(store.saved, [{ name: 'two', text: 'commit and push' }]);
  assert.ok(store.isHidden('write a poem'));
});

test('keeps every change made at the same time in one client', async (t) => {
  const { folder, path } = await setUp(t);
  const store = await openStore(path);
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.save(`name-${index}`, `prompt number ${index}`)));
  assert.equal((await openStore(path)).saved.length, 20);
  assert.deepEqual(await readdir(folder), ['store.json']);
});
