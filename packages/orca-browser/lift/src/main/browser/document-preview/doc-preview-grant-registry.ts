// Fire shim at the boundary of: orca src/main/browser/document-preview/doc-preview-grant-registry.ts
// Mode: shim
// Modifications: no page in Fire's browser is one of Orca's file previews.
export const resolveDocPreviewUrlFilePath = (_url: string): string | null => null
