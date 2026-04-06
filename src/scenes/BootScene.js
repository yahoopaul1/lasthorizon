/**
 * BootScene.js
 * Phase 1 development scene.
 *
 * Renders a text-based diagnostic panel so we can verify the resource system,
 * timeline engine, and event queue are all working before any art exists.
 *
 * Interactive controls:
 *   ADVANCE 10 YRS  — call advanceTime(10); blocked if event pending
 *   SAVE            — write state to localStorage
 *   NEW GAME        — wipe save and reload
 *   Event choices   — appear automatically when an event fires
 *
 * This scene will be replaced or augmented in Phase 2 (Command View).
 */

import Phaser from 'phaser';
import { initGameState, getGameState } from '../systems/gamestate.js';
import { advanceTime, ERAS } from '../systems/timeline.js';
import { resolveEventChoice } from '../systems/events.js';
import { recalculateRates } from '../systems/resources.js';
import { saveGame, loadGame, deleteSave } from '../saves/storage.js';

// ─── Palette (GDD §6.1) ────────────────────────────────────────────────────────
const C = {
  bg:        0x0d1b2a,
  panel:     0x0f2233,
  border:    0x1e3a50,
  teal:      '#4ecdc4',
  amber:     '#f7c948',
  white:     '#e8e8e8',
  grey:      '#7a8fa6',
  red:       '#e05252',
  green:     '#52e07a'
};

const FONT_MONO = { fontFamily: 'Courier New, monospace' };

export class BootScene extends Phaser.Scene {
  constructor() {
    super({ key: 'BootScene' });
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────────

  create() {
    const saved = loadGame();
    initGameState(saved || null);

    // Ensure perTick values are populated from the start
    recalculateRates(getGameState());

    this._buildUI();
    this._refresh();
  }

  // ─── UI Construction ────────────────────────────────────────────────────────

  _buildUI() {
    const W = this.scale.width;
    const H = this.scale.height;

    // ── Background panels ──
    this._drawPanel(0, 0, W, H, C.bg);
    this._drawPanel(10, 10, W - 20, 70, C.panel);         // header bar
    this._drawPanel(10, 90, 480, H - 170, C.panel);       // left: stats
    this._drawPanel(500, 90, W - 510, H - 170, C.panel);  // right: log

    // ── Header ──
    this.add.text(20, 22, 'THE LAST HORIZON', {
      ...FONT_MONO, fontSize: '22px', color: C.amber
    });
    this.headerText = this.add.text(280, 22, '', {
      ...FONT_MONO, fontSize: '13px', color: C.teal
    });
    this.add.text(20, 50, 'PHASE 1 DIAGNOSTIC — DATA MODEL', {
      ...FONT_MONO, fontSize: '11px', color: C.grey
    });

    // ── Left panel: stats ──
    this.statsText = this.add.text(20, 100, '', {
      ...FONT_MONO, fontSize: '13px', color: C.white,
      lineSpacing: 4,
      wordWrap: { width: 465 }
    });

    // ── Right panel: event log / event response ──
    this.add.text(510, 98, 'EVENT LOG', {
      ...FONT_MONO, fontSize: '11px', color: C.grey
    });
    this.logText = this.add.text(510, 118, '', {
      ...FONT_MONO, fontSize: '12px', color: C.white,
      lineSpacing: 4,
      wordWrap: { width: W - 530 }
    });

    // ── Event panel (hidden until event fires) ──
    this.eventPanel = this.add.container(0, 0).setVisible(false);
    this._buildEventPanel(W, H);

    // ── Bottom controls ──
    this._buildControls(W, H);
  }

  _buildEventPanel(W, H) {
    const panelX = 80, panelY = 80;
    const panelW = W - 160, panelH = H - 160;

    // Dim overlay
    const overlay = this.add.rectangle(W / 2, H / 2, W, H, 0x000000, 0.7);
    this.eventPanel.add(overlay);

    // Panel background
    const bg = this.add.rectangle(panelX + panelW / 2, panelY + panelH / 2, panelW, panelH, C.panel);
    bg.setStrokeStyle(2, C.border);
    this.eventPanel.add(bg);

    // Event name
    this.eventNameText = this.add.text(panelX + 20, panelY + 18, '', {
      ...FONT_MONO, fontSize: '18px', color: C.amber
    });
    this.eventPanel.add(this.eventNameText);

    // Event description
    this.eventDescText = this.add.text(panelX + 20, panelY + 52, '', {
      ...FONT_MONO, fontSize: '13px', color: C.white,
      wordWrap: { width: panelW - 40 }, lineSpacing: 4
    });
    this.eventPanel.add(this.eventDescText);

    // Choice buttons (up to 3)
    this.choiceBtns = [];
    for (let i = 0; i < 3; i++) {
      const btn = this.add.text(panelX + 20, panelY + 170 + i * 90, '', {
        ...FONT_MONO, fontSize: '13px', color: C.amber,
        backgroundColor: '#1a2a3a',
        padding: { x: 14, y: 10 },
        wordWrap: { width: panelW - 60 },
        lineSpacing: 3
      }).setInteractive();
      btn.on('pointerover', () => btn.setColor('#ffffff'));
      btn.on('pointerout',  () => btn.setColor(C.amber));
      this.eventPanel.add(btn);
      this.choiceBtns.push(btn);
    }
  }

  _buildControls(W, H) {
    const y = H - 60;
    const btns = [
      { label: '[ ADVANCE 10 YRS ]', x: 20,  key: 'advance'     },
      { label: '[ SAVE ]',           x: 235, key: 'save'        },
      { label: '[ NEW GAME ]',       x: 340, key: 'newgame'     },
      { label: '[ COMMAND VIEW ]',   x: 480, key: 'commandview' }
    ];

    for (const def of btns) {
      const btn = this.add.text(def.x, y, def.label, {
        ...FONT_MONO, fontSize: '14px', color: C.amber,
        backgroundColor: '#1a2a3a',
        padding: { x: 12, y: 8 }
      }).setInteractive();

      btn.on('pointerover', () => btn.setColor('#ffffff'));
      btn.on('pointerout',  () => btn.setColor(C.amber));

      btn.on('pointerdown', () => {
        if (def.key === 'advance')     this._onAdvance();
        if (def.key === 'save')        this._onSave();
        if (def.key === 'newgame')     this._onNewGame();
        if (def.key === 'commandview') this.scene.start('CommandView');
      });
    }
  }

  // ─── Controls ───────────────────────────────────────────────────────────────

  _onAdvance() {
    const result = advanceTime(10);
    if (!result) {
      this._appendLog('! Resolve current event before advancing.');
      return;
    }

    if (result.eraChanged) {
      this._appendLog(`>> ERA ${result.newEra} BEGINS: ${result.eraName}`);
    }
    if (result.retiredPersonnel.length > 0) {
      for (const p of result.retiredPersonnel) {
        this._appendLog(`  ${p.name} retired (age ${p.age}).`);
      }
    }
    if (result.firedEvents.length > 0) {
      this._showEventPanel(result.firedEvents[0]);
    }
    if (result.invasionReached) {
      this._appendLog('!! THE VEIL HAVE ARRIVED. GAME OVER.');
    }

    this._refresh();
  }

  _onSave() {
    const ok = saveGame(getGameState());
    this._appendLog(ok ? '  Game saved.' : '  Save failed!');
  }

  _onNewGame() {
    deleteSave();
    this.scene.restart();
  }

  // ─── Event panel ────────────────────────────────────────────────────────────

  _showEventPanel(event) {
    this.eventNameText.setText(event.name.toUpperCase());
    this.eventDescText.setText(event.description);
    this._appendLog(`>> EVENT: ${event.name}`);

    for (let i = 0; i < 3; i++) {
      const btn  = this.choiceBtns[i];
      const choice = event.choices[i];
      if (!choice) {
        btn.setVisible(false);
        continue;
      }

      const effectSummary = _formatEffects(choice.effects);
      btn.setVisible(true);
      btn.setText(`[${i + 1}] ${choice.label}\n    ${choice.description}\n    ${effectSummary}`);
      btn.removeAllListeners('pointerdown');
      btn.on('pointerdown', () => this._onChoiceSelected(event, choice.id));
    }

    this.eventPanel.setVisible(true);
  }

  _onChoiceSelected(event, choiceId) {
    resolveEventChoice(event, choiceId, getGameState());
    this.eventPanel.setVisible(false);

    const entry = getGameState().events.history.slice(-1)[0];
    this._appendLog(`  Choice: "${entry.chosenLabel}"`);
    this._refresh();
  }

  // ─── Display refresh ────────────────────────────────────────────────────────

  _refresh() {
    const state = getGameState();
    const { timeline, resources, personnel } = state;

    this.headerText.setText(
      `Year ${timeline.currentYear}  |  ${timeline.yearsRemaining} yrs remaining  |  Era ${timeline.currentEra}: ${_eraName(timeline.currentEra)}`
    );

    const active = personnel.roster.filter(p => p.active);

    const lines = [
      '─── RESOURCES ───────────────────────────',
      `Funding       ${_pad(resources.funding.current)}  (+${resources.funding.perTick.toFixed(1)}/yr)`,
      `Sci. Progress ${_pad(resources.sp.current)}  (+${resources.sp.perTick.toFixed(1)}/yr)`,
      `Intel         ${_pad(resources.intel.current)}  (+${resources.intel.perTick.toFixed(1)}/yr)`,
      `Public Morale ${_pad(resources.publicMorale.current)}%  (${resources.publicMorale.perTick >= 0 ? '+' : ''}${resources.publicMorale.perTick.toFixed(1)}/yr)`,
      `Readiness     ${_pad(resources.readiness.current)}  (+${resources.readiness.perTick.toFixed(1)}/yr)`,
      '',
      `─── FACILITIES (${state.facilities.built.length}) ──────────────────────`,
      ...state.facilities.built.map(f => `  ${f.name}  [Lv ${f.level}]`),
      '',
      `─── PERSONNEL (${active.length} active / ${personnel.roster.length} total) ──────`,
      ...active.map(p =>
        `  ${p.name.padEnd(22)} ${p.role.padEnd(12)} Sk:${p.skillLevel}  Age:${p.age}  ${p.role === 'agent' ? `Stress:${p.stress}` : p.specialization}`
      ),
      '',
      `─── RESEARCH ────────────────────────────`,
      `  In progress: ${state.research.inProgress ? state.research.inProgress.nodeId : 'none'}`,
      `  Unlocked: ${state.research.unlocked.join(', ')}`
    ];

    this.statsText.setText(lines.join('\n'));
  }

  _appendLog(line) {
    const current = this.logText.text;
    const lines   = current ? current.split('\n') : [];
    lines.push(line);
    // Keep last 30 lines
    if (lines.length > 30) lines.splice(0, lines.length - 30);
    this.logText.setText(lines.join('\n'));
  }

  // ─── Drawing helpers ────────────────────────────────────────────────────────

  _drawPanel(x, y, w, h, fillColor) {
    const rect = this.add.rectangle(x + w / 2, y + h / 2, w, h, fillColor);
    rect.setStrokeStyle(1, C.border);
    return rect;
  }
}

// ─── Module-level helpers ─────────────────────────────────────────────────────

function _pad(n) {
  return String(Math.floor(n)).padStart(6, ' ');
}

function _eraName(era) {
  return ERAS.find(e => e.era === era)?.name || '?';
}

function _formatEffects(effects) {
  if (!effects) return '';
  return Object.entries(effects)
    .map(([k, v]) => `${v >= 0 ? '+' : ''}${v} ${k}`)
    .join('  ');
}
