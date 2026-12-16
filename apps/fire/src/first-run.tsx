// fire: the first-run preview's entry (first-run.html). It runs the
// door's own entry first, so the window behind is the real Fire window with its real CSS, then lays the first-run
// overlay over it (@elmo/first-run). Built only by vite.first-run.config.ts; the door's build (index.html) never
// includes it.
import './main.tsx';
import '@elmo/first-run/first-run.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { FirstRunPreview } from '@elmo/first-run/FirstRunPreview';

createRoot(document.getElementById('first-run')!).render(
  <StrictMode>
    <FirstRunPreview />
  </StrictMode>,
);
