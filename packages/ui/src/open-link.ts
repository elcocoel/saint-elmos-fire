/** Open a web page outside Fire, on the device in the user's hands: through the shell where the window has one, in a new
 *  tab anywhere else (the iPhone app hands that to the phone's browser). Call it from the press itself, before anything
 *  that waits: a browser opens no tab later. The caller has checked the address. */
export function openLink(href: string): void {
  const shell = window.fireShell;
  if (shell?.capabilities.includes('openExternal')) void shell.send({ type: 'openExternal', url: href }).catch(() => {});
  else window.open(href, '_blank', 'noopener,noreferrer');
}
