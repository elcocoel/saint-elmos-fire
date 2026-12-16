export const HOLD = 1100;

/** The user's words being heard: the voice detector from the first sound until the message is handed on. */
const HEARING = new Set(['starting', 'speaking', 'stopping', 'stop']);

/** The HUD stays shown while any of these lasts, and fades HOLD after the last: it hears the user, the
 *  agent works (or the message is on its way), or the reply is being spoken. */
export function hudLive(vm: { sending: boolean; agentLiveState: string | null; audioInterruptEndpoint: string | null }): boolean {
  return vm.sending || HEARING.has(vm.agentLiveState ?? '') || !!vm.audioInterruptEndpoint;
}
export const motion = { reveal: 110, fade: 180, dim: Math.round(180 * 1.5), collapse: Math.round(180 * .66) };

export function recentActivity(change: (recent: boolean) => void, focused: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    bump(letGo = false) {
      if (timer && !letGo && !focused()) return;
      clearTimeout(timer);
      change(true);
      timer = setTimeout(() => change(false), HOLD);
    },
    close() { clearTimeout(timer); timer = undefined; },
  };
}
