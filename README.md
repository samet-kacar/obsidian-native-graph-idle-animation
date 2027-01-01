# Native Graph Idle Animation

![GitHub release](https://img.shields.io/github/v/release/samet-kacar/obsidian-native-graph-idle-animation)
![License](https://img.shields.io/github/license/samet-kacar/obsidian-native-graph-idle-animation)

Add subtle, continuous, drift-free idle breathing motion to the **native 2D Graph View** (both global and local graphs).

This plugin does **not** replace the native Graph View or modify global prototypes. Your existing node colors, sizes, labels, edge styling, and third-party styling plugins (such as Graph Styler) stay completely intact.

https://github.com/user-attachments/assets/e66da2f3-a295-42ee-a852-68cc3aa24cf1

## Features

- **Non-destructive motion:** Preserves your graph layout and visual styling without node drift.
- **Customizable feel:** 7 intensity levels and 7 speed levels with continuous phase integration (no jumps when adjusting settings).
- **Smart hover lock:** Hovered nodes lock at their exact rendered position for easy clicking, then smoothly blend back into motion on release.
- **Global & local support:** Works seamlessly in both global and local Graph Views.
- **Command palette control:** Quickly toggle motion via *Toggle idle animation*.
- **Accessibility-first:** Respects your OS `prefers-reduced-motion` setting out of the box.

## Installation

### From Community Plugins
1. Open **Settings → Community plugins**.
2. Select **Browse** and search for **Native Graph Idle Animation**.
3. Click **Install**, then **Enable**.

### Manual Installation
1. Download `main.js` and `manifest.json` from the [latest release](https://github.com/samet-kacar/obsidian-native-graph-idle-animation/releases/latest).
2. Create the folder `<your-vault>/.obsidian/plugins/native-graph-idle-animation/` and copy both files into it.
3. Reload Obsidian (or go to **Settings → Community plugins** and click reload).
4. Enable **Native Graph Idle Animation**.

## Settings

Requires **Obsidian 1.13.0+** (uses the declarative settings API so options are searchable in Obsidian's settings modal).

### Animation
| Setting | Default | Options |
| --- | --- | --- |
| Enable animation | ON | `ON` / `OFF` (also available via command palette) |
| Animation intensity | Medium | Ultra Low, Very Low, Low, Medium, High, Very High, Ultra High |
| Animation speed | Moderate | Ultra Slow, Very Slow, Slow, Moderate, Fast, Very Fast, Ultra Fast |

### Interaction
| Setting | Default | Description |
| --- | --- | --- |
| Idle delay | `2000 ms` | Wait time (`500`–`10000 ms`) after interaction before resuming when global pause is enabled. |
| Pause during interaction | OFF | Pause the entire graph animation while moving the pointer, zooming, or panning. |
| Pause hovered node | ON | Lock the hovered node at its current rendered position (via native `highlightNode` hit-testing) and smoothly blend it back into motion on release. |
| Resume transition | Smooth | Smoothly fade motion in over ~1.8 s (`Smooth`) or start immediately (`Instant`). |

### Accessibility & Maintenance
- **Respect reduced motion preference** (default: `ON`) automatically disables animation when OS `prefers-reduced-motion: reduce` is active.
- **Restore default settings** resets all options back to their defaults.

## Development

```bash
npm install
npm run typecheck
npm run build
```
