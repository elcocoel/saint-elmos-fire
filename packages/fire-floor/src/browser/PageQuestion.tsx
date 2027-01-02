// What a page asks the person, over the page that asks it: one form for all its questions, as Orca has it (1.4.328,
// browser-pane/page-prompts: a page's own dialog, a name and a password, what a site may use), and in Orca's words. Drawn
// with the parts of Fire's one question card. It covers its own page alone: another workspace's stays in reach beside it.
//   - Escape puts the question away: the page gets no answer. Block says no for as long as the browser runs.
//   - What is typed goes to the page and nowhere else: the whole card is the person's, and no agent reads or presses it.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Globe } from '@phosphor-icons/react';
import { RequestActions, RequestButton, RequestCard, RequestFact, RequestField, RequestNote, RequestText } from '@elmo/transcript/orca/components/native-chat/prompts/RequestCard';
import '@elmo/transcript/orca/native-chat-notices.css';
import type { Heard } from './line';

export type Asked = Extract<Heard, { t: 'asks' }>;
export type Answer = { yes?: boolean; text?: string; name?: string; password?: string };

const USES = { camera: 'Use your camera', microphone: 'Use your microphone', geolocation: 'Know your location', notifications: 'Show notifications' } as const;

/** A site by its name; whole where that isn't the usual, safe kind. */
const siteName = (origin: string) => origin.replace(/^https:\/\//, '');

function words(asked: Asked) {
  if (asked.kind === 'auth') return { title: 'Sign in', yes: 'Sign in', no: 'Cancel' };
  if (asked.kind === 'use') return { title: `${asked.from.startsWith('file:') ? 'This file' : siteName(asked.from)} wants to`, yes: 'Allow', no: 'Block' };
  if (asked.kind === 'passkey') return { title: `${asked.from.replace(/^https?:\/\//, '')} is waiting for a passkey`, yes: 'Open in browser', no: 'Cancel passkey' };
  return { title: asked.from && !asked.from.startsWith('file:') ? `${asked.from} says` : 'This page says', yes: 'OK', no: asked.kind === 'alert' ? null : 'Cancel' };
}

export function PageQuestion({ asked, focus, onAnswer }: { asked: Asked; /** The keys were the page's: they are the card's now. */ focus: boolean;
  onAnswer: (answer: Answer) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(asked.kind === 'prompt' ? asked.said : '');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => {
    if (!focus) return;
    const field = box.current?.querySelector('input');
    (field ?? box.current)?.focus({ preventScroll: true });
    field?.select();
  }, []);
  const { title, yes, no } = words(asked);
  const accept = () => onAnswer({ yes: true, ...(asked.kind === 'prompt' ? { text } : asked.kind === 'auth' ? { name, password } : {}) });
  // A page's own dialog has no third answer: put away is its Cancel. An alert has only the one.
  const away = () => onAnswer(asked.kind === 'auth' || asked.kind === 'use' || asked.kind === 'passkey' ? {} : { yes: asked.kind === 'alert' });
  const keys = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Enter') return;
    event.stopPropagation();
    if (event.repeat || event.nativeEvent.isComposing) event.preventDefault(); // an Enter still held from the page answers nothing
    else if (event.key === 'Escape') { event.preventDefault(); away(); }
    else if (!(event.target instanceof HTMLButtonElement) && asked.kind !== 'use' && asked.kind !== 'passkey') { event.preventDefault(); accept(); }
  };
  return (
    <div className="fm-browser-asks" data-surface-human-only="" onKeyDown={keys}>
      <div ref={box} className="fm-browser-question" tabIndex={-1}>
        <RequestCard mark={<Globe />} title={title} asks={asked.id} whole answers={<>
          <RequestActions>
            <RequestButton primary onClick={accept}>{yes}</RequestButton>
            {no ? <RequestButton onClick={() => onAnswer(asked.kind === 'auth' ? {} : { yes: false })}>{no}</RequestButton> : null}
          </RequestActions>
        </>}>
          {asked.kind === 'auth' ? <>
            <RequestFact>{`${asked.from} is asking for a username and password.`}</RequestFact>
            {asked.from.startsWith('http:') ? <RequestNote>Your connection to this site isn't private.</RequestNote> : null}
            {asked.again ? <RequestNote alert>That username or password didn't work.</RequestNote> : null}
            <RequestField ask="Username" value={name} onText={setName} />
            <RequestField ask="Password" type="password" value={password} onText={setPassword} />
          </> : asked.kind === 'use' ? asked.wants.map((use) => <RequestText key={use}>{USES[use]}</RequestText>)
            : asked.kind === 'passkey' ? <RequestFact>System passkeys aren’t available in Fire’s browser.</RequestFact>
            : <>
              {asked.text ? <RequestText>{asked.text}</RequestText> : null}
              {asked.kind === 'prompt' ? <RequestField ask="Answer" value={text} onText={setText} /> : null}
            </>}
        </RequestCard>
      </div>
    </div>
  );
}
