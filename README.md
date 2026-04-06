# The Last Horizon

A browser-based strategic survival game built with Phaser 3. You are the director of HORIZON — humanity's last classified defense initiative — with 400 years to prepare before an alien invasion reaches Earth.

## Gameplay

Manage a hidden facility across four eras, balancing resources and making hard choices that will determine humanity's fate.

- **Build & Upgrade** — construct research labs, power plants, covert ops centers, and more across a 4×3 facility grid
- **Personnel** — recruit scientists, engineers, and operatives; assign them to facilities to boost output
- **Research** — unlock technologies that improve your defenses across every resource category
- **Covert Operations** — run field missions for intel, funding, and strategic advantage
- **Council Sessions** — at each era boundary, face the Global Coalition Council; lobby delegates, resolve concerns, and secure the votes to keep HORIZON's mandate alive
- **Year Zero** — survive a three-crisis final battle gauntlet when the Veil arrive; your entire campaign determines the outcome

**Five outcome tiers:** Perfect Defense → Decisive Victory → Pyrrhic Victory → Defeat → Catastrophe

## Controls

| Action | Control |
|---|---|
| Advance time | `+1 YR`, `+5 YRS`, `+10 YRS`, `+20 YRS` buttons |
| Build / inspect facility | Click grid cell |
| Toggle audio | `[ ♪ ]` button (top-left HUD) |
| Save game | `[ SAVE ]` button |
| Debug view | `[ DEBUG ]` button |

## Running Locally

Requires [Node.js](https://nodejs.org/) 18+.

```bash
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

## Building for Production

```bash
npm run build
```

Output goes to `dist/`. Deploy the contents of that folder to any static host (Netlify, GitHub Pages, Vercel, etc.).

## Tech Stack

- [Phaser 3](https://phaser.io/) — game framework
- [Vite](https://vitejs.dev/) — build tooling
- Web Audio API — all audio is procedurally generated or filtered at runtime; no external audio pipeline required

## Project Structure

```
src/
  scenes/
    CommandView.js     # Primary game scene (~2600 lines)
    CouncilSession.js  # Council vote scene
    BootScene.js       # Diagnostic boot screen
  systems/
    gamestate.js       # Singleton save/load state
    audio.js           # Procedural ambient + SFX
    council.js         # Council logic and vote resolution
  data/
    delegates.json     # 8 nation delegates with event modifiers
    events.json        # 14 scripted events across eras 1–4
    final-battle.json  # Year Zero crisis scenarios
public/
  audio/               # Narrative audio stingers
```

## License

MIT — see [LICENSE](LICENSE)
