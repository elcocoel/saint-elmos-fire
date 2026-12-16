// Fire shim at the boundary of: orca src/renderer/src/store/slices/ui/ui-slice-contract.ts
// Mode: shim
// Modifications: UISlice is opaque. Orca's is the UI store slice: its types reach zustand, React and lucide-react. The carried hydration sanitizers read it as a type only.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type UISlice = any
