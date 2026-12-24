// A chat of an app connected on its own, as the user starts and opens one: same_as_orca_e2e.mjs and message_box_row_e2e.mjs.
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function waitFor(predicate, timeoutMs, stepMs = 100) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > end) return value;
    await sleep(stepMs);
  }
}
/** The engine's routes, for `base()`. */
export const engine = (base) => {
  const post = (path, body) => fetch(`${base()}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base() }, body: JSON.stringify(body),
  }).then((response) => response.json());
  const get = (path) => fetch(`${base()}${path}`).then((response) => response.json());
  const act = (action, args = {}) => post('/api/surface', { operation: 'invoke', action, arguments: args });
  return {
    post, get, act,
    /** A chat with an app connected on its own, started as New chat starts one. */
    async newChat(app) {
      const home = await waitFor(async () => (await get('/api/homes')).homes?.find((row) => row.id === app && row.state === 'connected'), 60000, 500);
      if (!home) throw new Error(`${app} did not connect: ${JSON.stringify(await get('/api/homes')).slice(0, 600)}`);
      const tree = await get(`/api/homes/${app}/tree`);
      const place = tree.start?.worktreeId ?? tree.projects[0].workspaces[0].id;
      const made = await post('/api/workspaces/start', { worktree: place, agent: home.agent ?? app });
      if (!made.sessionId) throw new Error(`no chat with ${app}: ${JSON.stringify(made)}`);
      return made.sessionId;
    },
    /** Show the chat in the open page. */
    async open(chat) {
      await waitFor(async () => (await get('/api/surface')).doors?.fire >= 1, 20000);
      let answer;
      await waitFor(async () => (answer = await act('chats.open', { chat })).ok !== false, 20000, 500);
      if (answer.ok === false) throw new Error(`the chat did not open: ${JSON.stringify(answer).slice(0, 300)}`);
    },
  };
};
