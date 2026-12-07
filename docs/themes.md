# Themes

**Settings → Appearance → Theme** sets the app's UI palette.
LearnHarness ships thirteen presets: Default (the original dark palette), Catppuccin
Latte, Frappé, Macchiato and Mocha, Rosé Pine and Rosé Pine Dawn, Gruvbox Dark, Ivory, Pastel, NvChad Onedark,
and the two skinned presets, Arcana (dark) and Vellum (light).
Each theme declares whether it is dark or light. The native window background
follows the effective background, including your override; native control symbols
choose a contrasting ink. Mermaid diagrams follow the theme's light/dark mode.
Generated figures keep their own colors and existing inversion controls. Plugins
that use the app's CSS tokens inherit them; plugin-specific palettes and artwork
are not rewritten.

## Overriding single colors

The **Colors** block under the theme grid has one field per theme color. A filled
field wins over the active theme; an empty field uses the theme's value, shown in
its hint. Overrides are kept when you switch themes, so a background you like
survives a change of palette. **Reset all** clears every override.

`background`, `bold` and `italic` keep their pre-theme settings keys
(`appearance.background`, `mdRendering.boldColor`, `mdRendering.italicColor`), so
values set in older versions keep working.

## Theme files

**Export JSON** downloads the active theme with your overrides applied. Importing
that file back reproduces what is on screen. **Import JSON** accepts a file in this
shape:

```json
{
	"name": "My Theme",
	"mode": "dark",
	"colors": {
		"background": "#1e1e2e",
		"surface": "#313244",
		"border": "#45475a",
		"text": "#cdd6f4",
		"textMuted": "#a6adc8",
		"accent": "#cba6f7",
		"bold": "#b4befe",
		"italic": "#f5c2e7",
		"code": "#fab387",
		"error": "#f38ba8",
		"success": "#a6e3a1",
		"warning": "#f9e2af"
	}
}
```

All twelve colors are required, as `#rgb` or `#rrggbb` hex. `mode` is `"dark"` or
`"light"`. A file with a missing or invalid key is refused, and the error names
the key.

| Key | Where it shows |
|---|---|
| `background` | Page background |
| `surface` | Cards, popovers, inputs; hover states derive from it |
| `border` | Borders and input outlines |
| `text` | Body text |
| `textMuted` | Secondary text and hints |
| `accent` | Focus rings, toggles, the selected theme card |
| `bold` | **Bold** text in lessons |
| `italic` | *Italic* text in lessons |
| `code` | Inline `code` in lessons |
| `error` | Errors, wrong answers, destructive actions |
| `success` | Correct answers, connected states |
| `warning` | Warnings and partial states |

## Skins: more than a palette

A theme file may carry `"skin": "arcana"`. A skin changes what colors cannot: typefaces, the page ground, ornament, and how the knowledge graph is drawn. The two presets that use it:

| Preset | Ground | Palette |
|---|---|---|
| Arcana | Midnight indigo with a star field and faint nebulae | Gilt accent, amethyst italics, verdigris code |
| Vellum | Parchment with paper grain and a browned edge | Rubric-red accent, lapis italics |

What the skin does (all in [`app/skins/arcana.css`](../app/skins/arcana.css), every rule under `html[data-skin="arcana"]`):

- **Type.** EB Garamond for reading and controls, Cormorant Garamond for titles, Cinzel for small capital labels. Code and numeric tables stay monospaced. A reading font chosen in Appearance still wins.
- **Frames and rules.** Cards, popovers and dialogs get a gilt double rule; structural borders, focus rings, selected tabs and scrollbars turn gilt.
- **Lesson prose.** A versal on the opening paragraph, a ruled underline on major headings, and a star at the centre of section breaks.
- **Knowledge graph.** Drawn as a star chart: what you hold is a four-pointed star, what you do not is a ring, over an engraved dial sized to the graph. With the learner layers on, known stars are gilt.

Color overrides still apply on top of a skinned theme, and Export keeps the `skin` key. An unknown skin name in an imported file is ignored: the palette still imports. To put the skin on your own palette, add `"skin": "arcana"` to its JSON and import it; `mode` decides between the night ground and the vellum one.

The skin turns its textures off under `prefers-contrast: more`. Plugins that draw their own artwork are not restyled.

## Where custom themes live

Imported themes are saved as `<id>.json` in the `themes/` folder of the app data
directory (`data/themes/` in a development checkout, or under Electron `userData`
in the desktop app). The id is a slug of the name; a name that collides with an
existing theme gets a `-2`, `-3`… suffix. Preset ids are reserved.

Removing the active custom theme switches back to Default and keeps your overrides.
If the selected file is removed or becomes invalid outside the app, the UI falls
back to Default; the next appearance save also repairs the saved selection, so
font and other appearance edits remain available.
