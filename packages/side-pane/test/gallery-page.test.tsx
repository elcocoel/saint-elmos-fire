// A gallery drawn as a page (an app's plugins in Settings) shows on the page itself, not in the page's closed detail.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import plugins from '../../saint-elmo-contract/world/homes/codex/plugins.json' with { type: 'json' };
import type { ListWithDetailsDescription } from '../src/list-with-details';
import { ListWithDetailsView } from '../src/ListWithDetailsView';

test("a page's gallery and its words are on the page", () => {
  const description = plugins as unknown as ListWithDetailsDescription;
  const html = renderToStaticMarkup(<ListWithDetailsView page description={description} chatId={null}
    home={{ id: 'codex', name: 'Codex', agent: 'codex', state: 'connected' } as never} section={{ id: 'plugins' } as never}
    onOpenChat={() => undefined} onActivateWorkspace={() => undefined} />);
  assert.match(html, /<div class="fm-section-page-detail"><\/div><div class="fm-gallery">/);
  assert.match(html, new RegExp(description.states.loading));
});
