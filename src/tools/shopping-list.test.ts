// Unit tests for the shopping list. The pure functions are tested on strings;
// the tools on a temp folder (my real list is never touched).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyChanges, getShoppingList, parseList, updateShoppingList } from './shopping-list.ts';

const HAND_WRITTEN = `# Lista de compras

- [ ] Arroz 5 kg
* Leche entera
- [x] Pan
- [ ] Leche descremada

Notas: comprar el aire antes de enero.
`;

test('parseList is tolerant: checkboxes, plain bullets and * all count; other lines are ignored', () => {
  assert.deepEqual(parseList(HAND_WRITTEN).map(({ text, done }) => ({ text, done })), [
    { text: 'Arroz 5 kg', done: false },
    { text: 'Leche entera', done: false },
    { text: 'Pan', done: true },
    { text: 'Leche descremada', done: false },
  ]);
});

test('add goes after the last item and keeps my notes and title untouched', () => {
  const { markdown, report } = applyChanges(HAND_WRITTEN, { add: ['Aire 12.000 BTU'] });
  assert.deepEqual(report.added, ['Aire 12.000 BTU']);
  assert.equal(markdown, HAND_WRITTEN.replace(
    '- [ ] Leche descremada\n',
    '- [ ] Leche descremada\n- [ ] Aire 12.000 BTU\n',
  ));
});

test('add is idempotent (accents/case ignored), also within the same call', () => {
  const { report } = applyChanges(HAND_WRITTEN, { add: ['ARROZ 5 KG', 'yerba', 'Yerba'] });
  assert.deepEqual(report.added, ['yerba']);
  assert.deepEqual(report.alreadyOnList, ['ARROZ 5 KG', 'Yerba']);
});

test('remove: unique partial match works, ambiguous and unknown remove nothing', () => {
  const { markdown, report } = applyChanges(HAND_WRITTEN, { remove: ['arroz', 'leche', 'cafe'] });
  assert.deepEqual(report.removed, ['Arroz 5 kg']);
  assert.deepEqual(report.ambiguous, [{ query: 'leche', matches: ['Leche entera', 'Leche descremada'] }]);
  assert.deepEqual(report.notFound, ['cafe']);
  assert.ok(!markdown.includes('Arroz'));
  assert.ok(markdown.includes('Leche entera') && markdown.includes('Notas:'));
});

test('an exact match wins over partial ones', () => {
  const { report } = applyChanges('- Leche\n- Leche entera\n', { remove: ['leche'] });
  assert.deepEqual(report.removed, ['Leche']);
});

test('tools: first add creates the file; get separates pending from done', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dealhound-list-'));
  assert.deepEqual(await getShoppingList({ dataDir }), { file: 'shopping-list.md', pending: [], done: [] });

  const r = await updateShoppingList({ add: ['arroz', 'yerba'] }, { dataDir });
  assert.deepEqual(r.list.pending, ['arroz', 'yerba']);
  assert.equal(await readFile(join(dataDir, 'shopping-list.md'), 'utf8'), '# Shopping list\n\n- [ ] arroz\n- [ ] yerba\n');

  await updateShoppingList({ remove: ['arroz'] }, { dataDir });
  assert.deepEqual((await getShoppingList({ dataDir })).pending, ['yerba']);
});
