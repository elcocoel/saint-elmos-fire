// The one-choice check (tools/check-one-choice.mjs): a second drawing is found, the standard given its contents is not.
import assert from 'node:assert/strict';
import test from 'node:test';
// @ts-expect-error a plain .mjs tool
import { scan, scanForm } from '../check-one-choice.mjs';

const found = (src: string, file = 'packages/files/src/Any.tsx') => scan(file, src).map((f: { choice: string }) => f.choice);

test('appearance: only AppearanceChoice draws light or dark and the themes', () => {
  assert.deepEqual(found(`{ kind: 'choice', options: manifest.appearanceProjection.modes.map(m => m) }`), ['appearance']);
  assert.deepEqual(found(`<ThemePicker themes={themes} />`), ['appearance']);
  assert.deepEqual(found(`<button data-theme-choice={theme.id}>`), ['appearance']);
  assert.deepEqual(found(`<div className="fm-modes">`), ['appearance']);
  assert.deepEqual(found(`<AppearanceChoice modes={manifest.appearanceProjection.modes}\n themes={pickerThemes(manifest.themeCatalog)} />`), []);
  assert.deepEqual(found(`<AppearanceChoice />\n<Chips modes={manifest.appearanceProjection.modes} />`), ['appearance']);
  assert.deepEqual(found(`// <ThemePicker`), []);
  assert.deepEqual(found(`.fm-other .fm-themes-choice { gap: 0; }`, 'packages/files/src/any.css'), ['appearance']);
  assert.deepEqual(found(`.fm-other .fm-themes { flex: 1; }`, 'packages/files/src/any.css'), []);
  assert.deepEqual(found(`<ThemePicker />`, 'packages/ui/src/AppearanceChoice.tsx'), []);
});

test('model: only the message box\'s picker draws a model and its effort', () => {
  assert.deepEqual(found(`<ModelChoiceList models={models} />`), ['model']);
  assert.deepEqual(found(`<EffortSegments\n efforts={chosen.efforts}\n />`), ['model']);
  assert.deepEqual(found(`{models.map(m => <button>{m.label}</button>)}`), ['model']);
  assert.deepEqual(found(`<button className="fm-model-item">`), ['model']);
  assert.deepEqual(found(`<ModelPicker current={model}\n models={models.map(m => ({ id: m.id, label: m.label }))} />`), []);
  assert.deepEqual(found(`<ModelPicker />\n<Menu items={models.map(m => m.label)} />`), ['model']);
  assert.deepEqual(found(`press({ model: '.fm-model-trigger' })`), []);
  assert.deepEqual(found(`<EffortSegments efforts={[{ value: 'off', label: 'Off' }]} />`), [], 'the plain segments stay free');
  assert.deepEqual(found(`.fm-other .fm-model-item { gap: 0; }`, 'packages/files/src/any.css'), ['model']);
});

test('model: an app\'s own setting for a model names itself one, and its effort', () => {
  const form = (...fields: object[]) => scanForm({ groups: [{ id: 'model', fields }] }).map((f: { text: string }) => f.text);
  assert.deepEqual(form({ id: 'model', kind: 'choice' }, { id: 'effortLevel', kind: 'choice' }), ['"id": "model"', '"id": "effortLevel"']);
  assert.deepEqual(form({ id: 'model', kind: 'choice', presentation: 'model', effortField: 'effortLevel' }, { id: 'effortLevel', kind: 'choice' }), []);
  assert.deepEqual(form({ id: 'model', kind: 'text' }, { id: 'outputStyle', kind: 'choice' }), []);
});

test('card: one of a few, each with a comment, is setup\'s card', () => {
  assert.deepEqual(found(`<button type="button" role="radio">\n<strong>{name}</strong>\n<small>{comment}</small></button>`), ['card']);
  assert.deepEqual(found(`<button role="radio" className="fm-row">\n<span className="fm-row-description">{comment}</span></button>`), ['card']);
  assert.deepEqual(found(`<div className="fr-tile--holds">`), ['card']);
  assert.deepEqual(found(`<button role="radio">{name}</button>\n<p className="fm-note">{note}</p>`), [], 'a name alone is no card');
  assert.deepEqual(found(`<ChoiceCard label={name} detail={comment} chosen onPick={pick} />`), []);
  assert.deepEqual(found(`.fm-other .fr-option-copy { gap: 0; }`, 'packages/files/src/any.css'), ['card']);
  assert.deepEqual(found(`<span className="fr-option-copy">`, 'packages/first-run/src/ChoiceCard.tsx'), []);
});
