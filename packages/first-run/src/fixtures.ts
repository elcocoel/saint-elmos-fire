// fire: the preview
// harness's Macs. The pages draw the engine's facts (GET /api/first-run, /api/first-run/chooser); the preview only asks
// the engine to try them on a smaller Mac's memory, so the set on page 1 can be seen to change with the Mac and the
// level: this one, a 16 GB one and an 8 GB one (where the small voice is what fits).
export const PREVIEW_MACS = [
  { id: 'this', label: 'This Mac', memoryGb: undefined },
  { id: '16', label: '16 GB', memoryGb: 16 },
  { id: '8', label: '8 GB', memoryGb: 8 },
] as const;
