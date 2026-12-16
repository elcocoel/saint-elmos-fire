// fire host file: which of the theme's code colours (@elmo/tokens/code-colours.ts) each Monaco token takes. A token
// also covers the ones under it ("string" covers "string.escape"), except where Monaco's own vs and vs-dark themes name
// the longer one; those are listed too, so none of Monaco's colours is left.
const TOKENS: Readonly<Record<string, string>> = {
  '--code-text': 'delimiter delimiter.html delimiter.xml operator.scss operator.sql operator.swift',
  '--code-comment': 'comment',
  '--code-keyword': 'keyword keyword.flow keyword.flow.scss tag annotation metatag metatag.html metatag.xml meta.scss meta.tag',
  '--code-string': 'string string.html string.sql string.yaml string.value.json regexp attribute.value attribute.value.html attribute.value.xml',
  '--code-number': 'number number.hex constant keyword.json attribute.value.number attribute.value.number.css attribute.value.unit attribute.value.unit.css attribute.value.hex.css',
  '--code-function': 'predefined predefined.sql',
  '--code-type': 'type tag.id.pug tag.class.pug',
  '--code-property': 'variable variable.predefined variable.parameter key string.key.json attribute.name metatag.content.html',
  '--status-error': 'invalid',
}

/** Monaco's rules, each token in the colour `read` gives for its role. */
export const codeRules = (read: (token: string) => string | null): { token: string; foreground: string }[] =>
  Object.entries(TOKENS).flatMap(([role, tokens]) => {
    const foreground = read(role)
    return foreground ? tokens.split(' ').map((token) => ({ token, foreground })) : []
  })
