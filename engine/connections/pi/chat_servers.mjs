// The tool servers Fire gives one chat, in Pi's own way (`pi.registerMcpServer`, its docs/extensions.md): for this run alone,
// beside those of the user's mcp.json, which stays as it is. A Pi without that call goes on without them.
export default function (pi) {
  for (const { name, ...config } of JSON.parse(process.env.FIRE_CHAT_SERVERS || '[]')) pi.registerMcpServer?.(name, config);
}
