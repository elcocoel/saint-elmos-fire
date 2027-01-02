// The page's view of generated/cursor.js (the types are the lift's own, whose imports only this package resolves).
type Point = { x: number; y: number };
export type AgentCursorController = {
  moveTo: (target: Point, sequence: number) => void;
  press: (target?: Point) => void;
  hasActivePressRings: () => boolean;
  setVisible: (visible: boolean) => void;
  reset: () => void;
  destroy: () => void;
};
export function createAgentCursor(layer: HTMLElement, options: {
  onArrived: (sequence: number) => void; reducedMotion: () => boolean; onHidden?: () => void; onPressRingsSettled?: () => void;
}): AgentCursorController;
export const AGENT_CURSOR_GLYPH_PATH: string;
