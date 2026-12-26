// A made-up model on this machine, for the maker's real Codex without an account: OpenAI's Responses API, streamed. It
// answers one short line, spends nothing, and writes down when each question came in and when its answer had gone out.
import http from 'node:http';

export const REPLY = 'Heard you.';
export const PORT = 9911;

const json = (res, body) => { res.writeHead(200, {'content-type': 'application/json'}); res.end(JSON.stringify(body)); };

function events(reply) {
  const item = {type: 'message', role: 'assistant', id: 'm1', status: 'completed', content: [{type: 'output_text', text: reply, annotations: []}]};
  const usage = {input_tokens: 5, input_tokens_details: null, output_tokens: 3, output_tokens_details: null, total_tokens: 8};
  return [{type: 'response.created', response: {id: 'r1'}},
    {type: 'response.output_item.added', output_index: 0, item: {...item, content: [], status: 'in_progress'}},
    {type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: reply},
    {type: 'response.output_item.done', output_index: 0, item},
    {type: 'response.completed', response: {id: 'r1', status: 'completed', output: [item], usage}}];
}

/** `calls`: every question, with the times it came in and its answer had gone out (milliseconds since 1970). */
export function startModel(calls) {
  const server = http.createServer((req, res) => {
    const came = Date.now();
    req.resume();
    req.on('end', () => {
      if (req.method !== 'POST') return json(res, {object: 'list', data: [{id: 'made-up', object: 'model'}], models: []});
      res.writeHead(200, {'content-type': 'text/event-stream'});
      for (const e of events(REPLY)) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end(() => calls.push({came, gone: Date.now()}));
    });
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, '127.0.0.1', () => resolve(server)); });
}
