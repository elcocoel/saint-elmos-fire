import assert from 'node:assert/strict';
import test from 'node:test';
import { crewReferenceText, displayCrewReferenceText } from '../src/crew-reference';

test('a Crew mention sends its routing line and renders only its label', () => {
  const text = '@Build assistant please check';
  const sent = crewReferenceText(text, [{ label: 'Build assistant', address: 'orca_session_id:codex_build' }]);
  assert.match(sent, /orca orchestration send --to orca_session_id:codex_build/);
  assert.equal(displayCrewReferenceText(sent), text);
  assert.equal(crewReferenceText('please check', [{ label: 'Build assistant', address: 'orca_session_id:codex_build' }]), 'please check');
});
