import type { TestContext } from 'node:test';
import { APP_STEPS } from '../src/homes';

// Give each step distinct text for this test. A button with its own copy would otherwise pass
// whenever that copy happened to match the table (or another action with the same word).
export function testAppSteps(t: TestContext) {
  const saved = { ...APP_STEPS };
  t.after(() => { Object.assign(APP_STEPS, saved); });
  return Object.keys(saved).map((key) => {
    const label = `Step ${key}`;
    Object.assign(APP_STEPS, { [key]: label });
    return { key, label, action: key === 'setup' ? 'sign-in' : key, step: key === 'setup' ? label : undefined };
  });
}
