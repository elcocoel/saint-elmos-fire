---
name: fire-themes
description: Make a theme for Fire when your user describes one ("a Coca-Cola theme", "make it metallic", "something calm for late nights"), and show it straight away. Colours and material on Saint Elmo's Theme Factory roles.
---

# Make your user a theme

Your user says "let's make a Coca-Cola theme", and you make it and put it on screen. Then they say "make it metallic", and you change it. Define the `fire` command for your shell in [AGENCY.md](AGENCY.md), then send the theme.

```bash
fire /api/surface '{"operation":"invoke","action":"themes.save","arguments":{"theme":{ … }, "mode":"dark"}}'
```

`themes.save` saves the theme for your user, checks that words stay readable, and shows it at once. Saving under the same name again changes that theme. "Undo" (`undo`) puts the last version back. `appearance.setTheme` switches between themes, `appearance.read` lists them, and `themes.remove` removes one your user made.

## The shape

```json
{
  "name": "Coca-Cola",
  "base": "pitch",
  "from": "the Coca-Cola brand: its red, white and a little black",
  "defaultMode": "dark",
  "modes": {
    "dark":  { "core": { "background": "#1a0002", "surfaceCard": "#2a0306", "surfaceElevated": "#3a080c",
                         "accent": "#f40009", "accentForeground": "#ffffff", "accentText": "#ff4d55",
                         "actionPrimary": "#f40009", "actionPrimaryForeground": "#ffffff",
                         "textPrimary": "#fff5f5", "textSecondary": "#f0c8ca", "textTertiary": "#c98e92" } },
    "light": { "core": { "background": "#ffffff", "surfaceCard": "#fff7f7", "accent": "#f40009",
                         "accentForeground": "#ffffff", "accentText": "#f40009", "actionPrimary": "#f40009",
                         "actionPrimaryForeground": "#ffffff", "textPrimary": "#1a0002",
                         "textSecondary": "#5c1a1e", "textTertiary": "#8a4a4e" } }
  },
  "material": {}
}
```

- **`base`** is a shipped theme to start from: `pitch` (Fire), `saint-elmo` (Saint Elmo), `constellation` (Brush), `meridian` (Windlass) or `brush-legacy` (Brush Legacy). Every role you don't give comes from the base.
- **Light and dark, always.** Write both modes; whatever you leave out in a mode comes from the base's same mode.
- **Colours** can be `#rrggbb`, `#rgb`, `rgb()` or `hsl()`. Where the base is see-through (`surfaceOverlay`, `accentSubtle`, the `health…Surface` and `…Border` roles), keep yours see-through too.
- **`group`** (a word or two) puts themes that belong together under one heading in the theme picker. Give it only when your user has such a set; without it, a theme is under "Yours".
- **`from`** says where the theme came from: a brand, a picture, a feeling. Fill it in.

## The roles

The window draws everything else from these: paint, glass, shadows and the backdrop. That is how every shipped theme works, so you never set those.

| Group | `core` roles | What they paint |
|---|---|---|
| The page | `background`, `foreground` | the floor behind the conversation and panes |
| Surfaces | `surfaceCard`, `surfaceMuted`, `surfaceSunken`, `surfaceElevated`, `surfaceOverlay` | the side panel and tab bar; quieter fills; wells such as the filter field; menus and the current row; the dim behind a dialog (shadows are made of it too) |
| Words | `textPrimary`, `textSecondary`, `textTertiary`, `textInverted` | words, from main to quiet; words on an inverted fill |
| Accent | `accent`, `accentForeground`, `accentText`, `accentHover`, `accentSubtle`, `accentMuted` | the theme's own colour; words on it; the accent as words; hover; soft fills |
| Actions | `actionPrimary`, `actionPrimaryForeground`, `actionPrimaryHover` | the main button and its words |
| Status | `statusSuccess`, `statusProgress`, `statusWarning`, `statusError`, `statusMandate`, `destructive`, `health{Ok,Warn,Error}{Surface,Border,Text,Solid}` | dots, banners and notices |
| Edges | `border`, `borderSubtle`, `borderFocus`, `input`, `ring` | lines, fields and keyboard focus |
| Avatar | `avatarSurface`, `avatarForeground`, `avatarBorder` | an agent's initial |

The `expressive` roles are `glassBg`, `glassBorder`, `brandBase`, `brandInk`, `brandEmboss`, `chart1`–`chart5`, `codeBlockBg` and `codeBlockText`.

A working pane’s bottom glow uses its mode’s `core.accent`. Set `expressive.workingLight` in that mode to give the glow its own colour.

### Code colours

Code in the chat and in files takes its colours from the theme. You don't have to set any: what you leave out is made from the theme's other colours. To set your own, add any of these to a mode's `expressive` roles:

| Role | What it colours | Made from, when you leave it out |
|---|---|---|
| `codeText` | plain code | `textPrimary` |
| `codeComment` | comments | `textTertiary` |
| `codeKeyword` | keywords, tags | `statusError` |
| `codeString` | strings | `statusSuccess` |
| `codeNumber` | numbers, `true`, `null` | `statusWarning` |
| `codeFunction` | function names | `statusMandate` |
| `codeType` | types, classes | `chart3` |
| `codeProperty` | properties, variables | `textSecondary` |

```json
"dark": { "expressive": { "codeKeyword": "#fb4934", "codeString": "#b8bb26", "codeComment": "#928374" } }
```

Code sits on `background`. These colours stay exactly as you write them, so a known palette keeps its quiet comments; `notes` names any that are under 4.5:1.

### Terminal colours

A theme may set its terminal's colours too, again among a mode's `expressive` roles: `terminalBackground`, `terminalForeground`, `terminalCursor`, the eight colours `terminalBlack`, `terminalRed`, `terminalGreen`, `terminalYellow`, `terminalBlue`, `terminalMagenta`, `terminalCyan` and `terminalWhite`, and their bright ones (`terminalBrightBlack` … `terminalBrightWhite`).

```json
"dark": { "expressive": { "terminalBackground": "#282828", "terminalBlue": "#458588", "terminalBrightBlue": "#83a598" } }
```

They are drawn exactly as you write them. What you leave out stays as the terminal has it today, and what your user picks in Settings, Terminal wins over the theme.

## Material: metallic, textured

You can set material for both modes (`"material"`) or for one (`"modes": {"dark": {"material": …}}`). Each value is a number. Every shipped theme uses the default, so the default is today's look.

| Role | Default (most) | What it draws |
|---|---|---|
| `textureGrain` | 0 (0.3) | a fine grain over the whole window, felt more than seen |
| `textureBrushed` | 0 (0.3) | fine horizontal streaks, like brushed metal |
| `textureSheen` | 0 (0.25) | a soft diagonal light across the window |
| `materialEdgeLitOpacity` | 0.12 (0.6) | the accent light from the edges of the pane that has the voice |
| `materialEdgeLowOpacity` | 0.04 (0.2) | the tint over the pane in front |
| `materialGridDotOpacity` | 0.05 (0.3) | the dots behind the conversation; under 0.05 they can't be seen, so 0.05 is the least, and 0 turns them off |

- **"Metallic":** use cool, low-saturation greys for the surfaces (in dark mode, for example, `background` `#16181b`, `surfaceCard` `#23262b`, `surfaceElevated` `#3a3f46`, `surfaceMuted` `#2c3036`). Set `textureBrushed` to 0.1–0.15, `textureSheen` to 0.08–0.12 and `materialEdgeLitOpacity` to 0.25–0.35. Keep the brand's accent.
- **"Textured", "grainy", "paper":** set `textureGrain` to 0.05–0.12 and use warmer surfaces.
- **"Glowing":** raise `materialEdgeLitOpacity` and use a stronger `accentSubtle`.

## What a theme can't do yet

If your user asks for one of these, say so in one line and do the nearest thing:
- **Fonts, sizes, spacing, corner radius, motion:** every theme shares one set, so a brand's script lettering can't come in.
- **Gradient buttons:** `actionPrimary` is one colour.
- **Pictures as textures** (paper, carbon weave, wood): there is only grain, brushed lines and sheen, in one layer over the whole window, the same on every surface.
- **Logos and marks:** never. A theme takes a brand's colours and feel, not its logo.

## Words stay readable

The Theme Factory's checks run on every theme: words need a 4.5:1 contrast with what they sit on, including on glass and under the sheen. A colour that falls short moves by the smallest lightness step that passes, keeping its hue (the code and terminal colours you set yourself are the exception: they stay). A sheen that washes words out is turned down. Nothing is refused.

The answer's `nudged` says what moved, and `notes` says what was read differently from what you wrote. If a change is something your user would notice, tell them in one line ("I darkened the red a touch so white reads on it").

## Ways in

- **A brand guide or hex codes:** put them straight onto the roles. Don't editorialize.
- **References or a vibe** ("like a 70s diner"): interpret them, and say in one line what you took from where.
- **A feeling or an audience** ("calm, for late nights"): choose the palette, apply it, and give one line of why.

Asking is consent. Don't ask which way in, and don't ask for approval: show the theme, and undo is the way back. Put what it came from in `from`.

## Where it lives

Each theme is a file, `~/.fire/themes/<id>.json`, kept per user beside the shipped themes, which never change. Every door lists it after the shipped ones. A file with a shipped theme's id (not one of the five under `base`) takes that theme's place.

You may write the file yourself, and the next read shows it. `themes.save` also shows it at once and checks it. The window always draws the checked version, and `themes.save` saves that version.
