// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
export type ComposerModule = Readonly<{
  className: string | undefined;
  placeholder: string | undefined;
}>;

export const incumbentComposerModule: ComposerModule = Object.freeze({
  className: undefined,
  placeholder: undefined,
});

export function createCandidateComposerModule(className: string): ComposerModule {
  return Object.freeze({
    className,
    placeholder: 'Write a message…',
  });
}
