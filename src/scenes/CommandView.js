/**
 * CommandView.js
 * The primary game screen — Phase 2 implementation.
 *
 * Layout (1280 × 720):
 *   ┌────────────────────────────────────────────────────────────────────────┐
 *   │  TOP HUD (full width, 65px) — resources, era, countdown               │
 *   ├────────────────────────────────────────┬───────────────────────────────┤
 *   │  FACILITY GRID (5 × 4, ~760px wide)    │  INFO PANEL (~490px)          │
 *   │  Click cell → select                   │  Context: overview / build /  │
 *   │  Empty cell shows "+"                  │          facility detail       │
 *   │  Built cell shows colour + name + Lv   │                               │
 *   ├────────────────────────────────────────┴───────────────────────────────┤
 *   │  BOTTOM BAR — Save | Debug | Advance time                              │
 *   └────────────────────────────────────────────────────────────────────────┘
 */

import Phaser from 'phaser';
import { initGameState, getGameState } from '../systems/gamestate.js';
import { advanceTime, ERAS, rollActionCost } from '../systems/timeline.js';
import { recalculateRates, getMoraleMultiplier } from '../systems/resources.js';
import { resolveEventChoice } from '../systems/events.js';
import { buildSessionDelegates } from '../systems/council.js';
import { startAmbient, stopAmbient, playSFX, setAudioEnabled, isAudioEnabled, playAudioFile } from '../systems/audio.js';
import {
  getGridCell,
  queueConstruction,
  queueUpgrade,
  rushConstruction,
  maintainFacility,
  assignPersonnel,
  unassignPersonnel,
  hasPendingConstruction,
  getConstructionProject,
  canAffordBuild,
  canAffordUpgrade,
  ensureStartingPlacement,
  getFacilityDef,
  ALL_FACILITY_TYPES,
  FACILITY_COLORS,
  FACILITY_ACCENT_COLORS,
  formatFacilityRates
} from '../systems/facilities.js';
import {
  getAvailableOperations,
  getOperationDef,
  sampleOperations,
  canQueueOperation,
  queueOperation
} from '../systems/operations.js';
import { saveGame, loadGame } from '../saves/storage.js';
import {
  ALL_NODES,
  getNodeDef,
  isCompleted,
  isInProgress,
  isAvailable,
  startResearch
} from '../systems/research.js';
import FINAL_BATTLE_DATA from '../data/final-battle.json';

// ─── Shared label maps ────────────────────────────────────────────────────────
const RATE_LABELS = {
  sp:          'SP',
  intel:       'Intel',
  funding:     'Funding',
  publicMorale:'Morale',
  readiness:   'Readiness'
};

// ─── Colour palette (GDD §6.1) ────────────────────────────────────────────────
const CLR = {
  bg:          0x0d1b2a,
  panel:       0x0f2233,
  panelDark:   0x091929,
  border:      0x1e3a50,
  cellEmpty:   0x0c1f30,
  cellHover:   0x152d40,
  selectBdr:   0xf7c948,
  teal:        '#4ecdc4',
  amber:       '#f7c948',
  white:       '#e8e8e8',
  grey:        '#5a7a96',
  lightGrey:   '#8aaccc',
  red:         '#e05252',
  green:       '#52e07a',
  disabled:    '#3a4a5a'
};
const FONT = { fontFamily: 'Courier New, monospace' };

// ─── Grid constants ───────────────────────────────────────────────────────────
const GRID_COLS    = 4;    // 4×3 grid — 12 facility slots
const GRID_ROWS    = 3;
const CELL_W       = 180;  // cells grow to fill freed space
const CELL_H       = 155;
const CELL_GAP     = 5;
const GRID_X       = 10;   // left edge of grid
const GRID_Y       = 75;   // top edge of grid (below HUD)
const INFO_X       = GRID_X + (CELL_W + CELL_GAP) * GRID_COLS + 8;  // ~783
const INFO_Y       = GRID_Y;
const INFO_W       = 1280 - INFO_X - 8;   // ~489
const INFO_H       = CELL_H * GRID_ROWS + CELL_GAP * (GRID_ROWS - 1);  // ~527
const HUD_H        = 65;
const BOTTOM_Y     = GRID_Y + INFO_H + 8; // ~610

export class CommandView extends Phaser.Scene {
  constructor() {
    super({ key: 'CommandView' });
  }

  // ─── Phaser lifecycle ────────────────────────────────────────────────────────

  create() {
    // Load or init game state
    const saved = loadGame();
    initGameState(saved || null);

    const state = getGameState();
    recalculateRates(state);           // ensure perTick is current
    ensureStartingPlacement(state);    // place Lab Alpha at (0,0) if grid is empty

    // Selection state
    this._selectedCol = null;
    this._selectedRow = null;

    // Active info panel tab: 'base' | 'personnel' | 'log' | 'research'
    this._activeTab = 'base';

    // Active branch within the research tab
    this._researchBranch = 'propulsion';

    // Info panel: list of Phaser objects created per refresh (destroyed on next refresh)
    this._infoPanelItems = [];

    // Info panel scroll state
    this._infoPanelScrollY = 0;    // px scrolled from top (0 = top of content)
    this._infoPanelMaxY    = INFO_Y + 44; // logical Y of bottom-most rendered item
    this._infoPanelMask    = null; // GeometryMask — set in _buildInfoPanel

    // Event modal container (built once, shown/hidden)
    this._eventModal = null;

    // Operations panel — cached random sample (3 of N era-eligible ops shown at a time)
    this._sampledOpIds  = null;
    this._sampledOpsEra = null;

    // Final battle state
    this._fbPhase         = null;   // 'intro' | 'choice' | 'result' | 'outcome'
    this._fbCrisisIdx     = 0;      // 0–2 (which of the 3 crises we're on)
    this._fbCrisisResults = [];     // [{ crisisId, choiceId, success, score, roll, required }]
    this._fbTotalScore    = 0;
    this._fbModal         = null;   // container ref
    this._fbModalObjs     = [];     // dynamic content objects inside the modal
    this._isReviewMode    = false;

    // Build all UI sections
    this._buildBackground();
    this._buildHUD();
    this._buildGridArea();
    this._buildInfoPanel();
    this._buildBottomBar();
    this._buildEventModal();
    this._buildOperationResultModal();
    this._buildFinalBattleModal();

    // Initial draw
    this._refreshGrid();
    this._refreshHUD();
    this._setActiveTab('base');   // highlights BASE tab and renders overview

    // ── Audio ──────────────────────────────────────────────────────────────────
    // Global click SFX on every interactive object in this scene
    this.input.on('gameobjectdown', () => playSFX('click'));
    // Ambient drone (starts on first user interaction if context is suspended)
    startAmbient('command');

    // ── Handle return from CouncilSession ──────────────────────────────────────
    const sceneData = this.scene.settings.data;
    if (sceneData?.fromCouncil) {
      const { councilTier, voteFor } = sceneData;
      const TIER_NOTICES = {
        unanimous: `COUNCIL — UNANIMOUS (${voteFor}-0): +500 Funding, +10 Morale. Coalition energised.`,
        majority:  `COUNCIL — MAJORITY VOTE (${voteFor}-${8 - voteFor}): Coalition holds. Mandate renewed.`,
        narrow:    `COUNCIL — NARROW MARGIN (4-4): Coalition holds by a thread. -300 Funding penalty.`,
        fail:      `COUNCIL FAILED (${voteFor} votes). Coalition dissolved. HORIZON mandate revoked.`
      };
      this._appendNotice(TIER_NOTICES[councilTier] || 'Council session concluded.');

      // Council fail triggers game over — same display path as final battle catastrophe
      if (councilTier === 'fail') {
        const st = getGameState();
        this._fbTotalScore = 0;
        this._fbPhase      = 'outcome';
        this._fbModal.setVisible(true);
        this._renderFinalBattlePhase();
      }
    }
  }

  // ─── Background ──────────────────────────────────────────────────────────────

  _buildBackground() {
    // Full canvas background
    this.add.rectangle(640, 360, 1280, 720, CLR.bg);

    // HUD bar
    this.add.rectangle(640, HUD_H / 2, 1280, HUD_H, CLR.panel)
      .setStrokeStyle(1, CLR.border);

    // Grid area background
    const gridW = (CELL_W + CELL_GAP) * GRID_COLS - CELL_GAP;
    const gridH = (CELL_H + CELL_GAP) * GRID_ROWS - CELL_GAP;
    this.add.rectangle(
      GRID_X + gridW / 2,
      GRID_Y + gridH / 2,
      gridW + 10,
      gridH + 10,
      CLR.panelDark
    ).setStrokeStyle(1, CLR.border);

    // Info panel background
    this.add.rectangle(
      INFO_X + INFO_W / 2,
      INFO_Y + INFO_H / 2,
      INFO_W,
      INFO_H,
      CLR.panel
    ).setStrokeStyle(1, CLR.border);

    // Bottom bar background (taller to fit project strip + advance buttons)
    this.add.rectangle(640, BOTTOM_Y + 53, 1280, 106, CLR.panel)
      .setStrokeStyle(1, CLR.border);

    // Brand label
    this.add.text(16, 8, 'HORIZON COMMAND', {
      ...FONT, fontSize: '16px', color: CLR.amber
    });
  }

  // ─── HUD ─────────────────────────────────────────────────────────────────────

  _buildHUD() {
    // Resource displays — we store references to update them each refresh
    const resources = [
      { key: 'funding',      label: 'FUNDING',  x: 230 },
      { key: 'sp',           label: 'SCI.PROG', x: 400 },
      { key: 'intel',        label: 'INTEL',    x: 555 },
      { key: 'publicMorale', label: 'MORALE',   x: 700 },
      { key: 'readiness',    label: 'READINESS',x: 860 }
    ];

    this._hudRefs = {};

    for (const r of resources) {
      // Label
      this.add.text(r.x, 10, r.label, {
        ...FONT, fontSize: '10px', color: CLR.grey
      });
      // Value
      this._hudRefs[r.key] = this.add.text(r.x, 26, '...', {
        ...FONT, fontSize: '15px', color: CLR.white
      });
      // Rate
      this._hudRefs[`${r.key}_rate`] = this.add.text(r.x, 46, '...', {
        ...FONT, fontSize: '11px', color: CLR.teal
      });
    }

    // Era badge
    this._eraText = this.add.text(1010, 10, '', {
      ...FONT, fontSize: '11px', color: CLR.grey
    });
    this._eraNameText = this.add.text(1010, 26, '', {
      ...FONT, fontSize: '13px', color: CLR.amber
    });

    // Countdown clock (always visible — GDD §6.1)
    this.add.text(1145, 10, 'YEARS LEFT', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    this._clockText = this.add.text(1145, 26, '', {
      ...FONT, fontSize: '22px', color: CLR.red
    });
    this._yearText = this.add.text(1145, 50, '', {
      ...FONT, fontSize: '11px', color: CLR.lightGrey
    });

    // Audio toggle — opt-in, off by default
    const audioOn = isAudioEnabled();
    this._audioBtn = this.add.text(14, 28, audioOn ? '[ ♪ ON  ]' : '[ ♪ OFF ]', {
      ...FONT, fontSize: '11px',
      color: audioOn ? CLR.teal : CLR.grey,
      backgroundColor: '#0a1520', padding: { x: 8, y: 4 }
    }).setOrigin(0, 0.5).setInteractive();
    this._audioBtn.on('pointerover', () => this._audioBtn.setColor(CLR.white));
    this._audioBtn.on('pointerout', () => {
      this._audioBtn.setColor(isAudioEnabled() ? CLR.teal : CLR.grey);
    });
    this._audioBtn.on('pointerdown', () => {
      const nowOn = !isAudioEnabled();
      setAudioEnabled(nowOn);
      if (nowOn) {
        startAmbient('command');
        this._audioBtn.setText('[ ♪ ON  ]').setColor(CLR.teal);
      } else {
        stopAmbient(0.5);
        this._audioBtn.setText('[ ♪ OFF ]').setColor(CLR.grey);
      }
    });
  }

  _refreshHUD() {
    const state   = getGameState();
    const { timeline, resources } = state;

    // Resources
    const fmtVal  = n => String(Math.floor(n));
    const fmtRate = n => (n >= 0 ? `+${n.toFixed(1)}` : n.toFixed(1)) + '/yr';

    const moraleMult = getMoraleMultiplier(resources.publicMorale.current);
    const moraleModified = moraleMult !== 1.0;

    for (const key of ['funding', 'sp', 'intel', 'publicMorale', 'readiness']) {
      const r = resources[key];
      // Show negative morale without cap; hide cap for readiness until it's reached
      const showMax = r.max !== null && r.current >= r.max;
      const valStr = r.current < 0
        ? String(Math.floor(r.current))
        : fmtVal(r.current) + (showMax ? `/${r.max}` : '');
      this._hudRefs[key].setText(valStr);

      const affected = moraleModified && key !== 'publicMorale';
      const multLabel = affected
        ? ` [×${moraleMult === 0.25 ? '.25' : moraleMult === 0.5 ? '.5' : moraleMult === 0.9 ? '.9' : '1.25'}]`
        : '';
      this._hudRefs[`${key}_rate`].setText(fmtRate(r.perTick) + multLabel);
      this._hudRefs[`${key}_rate`].setColor(affected ? CLR.amber : CLR.teal);
    }
    // Reset morale rate colour (morale itself is never asterisked)
    this._hudRefs['publicMorale_rate'].setColor(CLR.teal);

    // Era
    const era = ERAS.find(e => e.era === timeline.currentEra) || ERAS[0];
    this._eraText.setText(`ERA ${timeline.currentEra}`);
    this._eraNameText.setText(era.name);

    // Clock
    this._clockText.setText(String(timeline.yearsRemaining));
    this._yearText.setText(`Year ${timeline.currentYear}`);
  }

  // ─── Grid ─────────────────────────────────────────────────────────────────────

  _buildGridArea() {
    // _cells[col][row] holds the Phaser objects for each cell
    this._cells = [];

    for (let col = 0; col < GRID_COLS; col++) {
      this._cells[col] = [];

      for (let row = 0; row < GRID_ROWS; row++) {
        const cx = GRID_X + col * (CELL_W + CELL_GAP) + CELL_W / 2;
        const cy = GRID_Y + row * (CELL_H + CELL_GAP) + CELL_H / 2;

        // Background rectangle (filled when built, dark when empty)
        const bg = this.add.rectangle(cx, cy, CELL_W, CELL_H, CLR.cellEmpty)
          .setStrokeStyle(1, CLR.border)
          .setInteractive();

        // "+" symbol for empty cells
        const plus = this.add.text(cx, cy - 14, '+', {
          ...FONT, fontSize: '28px', color: CLR.grey
        }).setOrigin(0.5);

        const buildLabel = this.add.text(cx, cy + 18, 'BUILD', {
          ...FONT, fontSize: '10px', color: CLR.grey
        }).setOrigin(0.5);

        // Facility name label (shown when built)
        const nameLabel = this.add.text(cx, cy - 20, '', {
          ...FONT, fontSize: '12px', color: CLR.white,
          wordWrap: { width: CELL_W - 12 }, align: 'center'
        }).setOrigin(0.5);

        // Level badge
        const levelLabel = this.add.text(cx + CELL_W / 2 - 4, cy - CELL_H / 2 + 4, '', {
          ...FONT, fontSize: '11px', color: CLR.amber
        }).setOrigin(1, 0);

        // Built-year label (small, bottom-right)
        const yearLabel = this.add.text(cx, cy + 20, '', {
          ...FONT, fontSize: '10px', color: CLR.grey
        }).setOrigin(0.5);

        // Condition indicator (shown when condition < 100)
        const conditionLabel = this.add.text(cx, cy + 36, '', {
          ...FONT, fontSize: '9px', color: CLR.grey
        }).setOrigin(0.5).setVisible(false);

        // Hover effects
        bg.on('pointerover', () => {
          if (this._selectedCol !== col || this._selectedRow !== row) {
            bg.setFillStyle(CLR.cellHover);
          }
        });
        bg.on('pointerout', () => {
          if (this._selectedCol !== col || this._selectedRow !== row) {
            this._restoreCellFill(col, row);
          }
        });

        // Click handler
        bg.on('pointerdown', () => this._selectCell(col, row));

        this._cells[col][row] = { bg, plus, buildLabel, nameLabel, levelLabel, yearLabel, conditionLabel };
      }
    }
  }

  _refreshGrid() {
    const state    = getGameState();
    const constProj = getConstructionProject(state);

    for (let col = 0; col < GRID_COLS; col++) {
      for (let row = 0; row < GRID_ROWS; row++) {
        const cell     = this._cells[col][row];
        const facility = getGridCell(col, row, state);
        const selected = (this._selectedCol === col && this._selectedRow === row);

        // Check if this cell has an in-progress build project
        const underConstruction = (
          constProj?.type === 'build' &&
          constProj.col === col &&
          constProj.row === row
        );

        if (facility) {
          // Built cell
          const fillColor = FACILITY_COLORS[facility.type] || 0x2a3a4a;
          const condition = facility.condition ?? 100;

          // Border reflects condition: amber warning < 80%, red critical < 50%
          let borderColor = CLR.border;
          if (!selected) {
            if (condition < 50)      borderColor = 0xe05252;
            else if (condition < 80) borderColor = 0xf7a020;
          }

          cell.bg.setFillStyle(fillColor);
          cell.bg.setStrokeStyle(selected ? 3 : 1, selected ? CLR.selectBdr : borderColor);
          cell.plus.setVisible(false);
          cell.buildLabel.setVisible(false);
          cell.nameLabel.setText(facility.name).setColor(CLR.white).setVisible(true);
          cell.levelLabel.setText(`Lv${facility.level}`).setVisible(true);
          cell.yearLabel.setText(`Est. ${facility.builtYear}`).setColor(CLR.grey).setVisible(true);

          // Condition indicator only when below perfect
          if (condition < 99) {
            const condClr = condition < 50 ? CLR.red : condition < 80 ? CLR.amber : CLR.grey;
            cell.conditionLabel
              .setText(`♥ ${Math.round(condition)}%`)
              .setColor(condClr)
              .setVisible(true);
          } else {
            cell.conditionLabel.setVisible(false);
          }
        } else if (underConstruction) {
          // Under-construction cell (pending build project)
          cell.bg.setFillStyle(selected ? 0x3a2a00 : 0x2a1e00);
          cell.bg.setStrokeStyle(selected ? 2 : 1, selected ? CLR.selectBdr : 0x6a5000);
          cell.plus.setVisible(false);
          cell.buildLabel.setVisible(false);
          cell.nameLabel.setText(constProj.label).setColor(CLR.amber).setVisible(true);
          cell.levelLabel.setText('').setVisible(false);
          cell.yearLabel.setText('BUILDING...').setColor(CLR.amber).setVisible(true);
          cell.conditionLabel.setVisible(false);
        } else {
          // Empty cell
          cell.bg.setFillStyle(selected ? 0x1a3040 : CLR.cellEmpty);
          cell.bg.setStrokeStyle(selected ? 2 : 1, selected ? CLR.selectBdr : CLR.border);
          cell.plus.setColor(selected ? CLR.amber : CLR.grey).setVisible(true);
          cell.buildLabel.setColor(selected ? CLR.amber : CLR.grey).setVisible(true);
          cell.nameLabel.setText('').setVisible(false);
          cell.levelLabel.setText('').setVisible(false);
          cell.yearLabel.setText('').setVisible(false);
          cell.conditionLabel.setVisible(false);
        }
      }
    }
  }

  _restoreCellFill(col, row) {
    const state    = getGameState();
    const cell     = this._cells[col][row];
    const facility = getGridCell(col, row, state);
    if (facility) {
      cell.bg.setFillStyle(FACILITY_COLORS[facility.type] || 0x2a3a4a);
    } else {
      cell.bg.setFillStyle(CLR.cellEmpty);
    }
  }

  // ─── Cell selection ───────────────────────────────────────────────────────────

  _selectCell(col, row) {
    // Deselect previously selected cell appearance
    if (this._selectedCol !== null) {
      this._restoreCellFill(this._selectedCol, this._selectedRow);
    }

    this._selectedCol = col;
    this._selectedRow = row;
    this._refreshGrid();

    // Clicking a cell always switches to the BASE tab so build/detail is visible
    this._setActiveTab('base');
  }

  _clearSelection() {
    if (this._selectedCol !== null) {
      this._restoreCellFill(this._selectedCol, this._selectedRow);
    }
    this._selectedCol = null;
    this._selectedRow = null;
    this._resetInfoScroll();  // deselecting changes content — scroll back to top
    this._refreshGrid();
  }

  // ─── Info panel ───────────────────────────────────────────────────────────────

  _buildInfoPanel() {
    // ── Permanent tab bar at top of info panel ──
    // Four tabs: BASE, PERSONNEL, LOG, RESEARCH
    const TAB_DEFS = [
      { key: 'base',      label: '  BASE  '    },
      { key: 'personnel', label: 'PERSONNEL'   },
      { key: 'log',       label: '  LOG  '     },
      { key: 'research',  label: 'RESEARCH'    }
    ];
    const tabY  = INFO_Y + 8;
    const tabW  = Math.floor((INFO_W - 18) / 4);

    this._tabBtns = {};
    TAB_DEFS.forEach((def, i) => {
      const tabX = INFO_X + 6 + i * (tabW + 2);
      const btn  = this.add.text(tabX, tabY, def.label, {
        ...FONT, fontSize: '12px',
        color:           CLR.grey,
        backgroundColor: '#0c1e2e',
        padding:         { x: 0, y: 6 },
        fixedWidth:      tabW,
        align:           'center'
      }).setInteractive();

      btn.on('pointerover', () => { if (this._activeTab !== def.key) btn.setColor(CLR.white); });
      btn.on('pointerout',  () => { if (this._activeTab !== def.key) btn.setColor(CLR.grey);  });
      btn.on('pointerdown', () => this._setActiveTab(def.key));

      this._tabBtns[def.key] = btn;
    });

    // Separator line under tab bar
    this.add.rectangle(INFO_X + INFO_W / 2, INFO_Y + 36, INFO_W - 4, 1, CLR.border);

    // ── Geometry mask — clips scrolled content to panel content area ──────────
    const CLIP_X = INFO_X + 2;
    const CLIP_Y = INFO_Y + 40;
    const CLIP_W = INFO_W - 14;   // leave room for scrollbar on right
    const CLIP_H = INFO_H - 42;
    const maskGfx = this.add.graphics();
    maskGfx.fillRect(CLIP_X, CLIP_Y, CLIP_W, CLIP_H);
    this._infoPanelMask = new Phaser.Display.Masks.GeometryMask(this, maskGfx);

    // ── Persistent scrollbar track and thumb ─────────────────────────────────
    const SBAR_X    = INFO_X + INFO_W - 7;
    const SBAR_TOP  = INFO_Y + 42;
    const SBAR_H    = INFO_H - 44;
    this._scrollTrack = this.add.rectangle(SBAR_X, SBAR_TOP + SBAR_H / 2, 5, SBAR_H, 0x0c1620)
      .setDepth(2);
    this._scrollThumb = this.add.rectangle(SBAR_X, SBAR_TOP, 5, 40, 0x2a4a6a)
      .setOrigin(0.5, 0).setDepth(2).setVisible(false);

    // ── Mouse-wheel listener ──────────────────────────────────────────────────
    this.input.on('wheel', (_pointer, _objs, _dx, deltaY) => {
      const px = _pointer.x, py = _pointer.y;
      if (px < INFO_X || px > INFO_X + INFO_W || py < INFO_Y + 40 || py > INFO_Y + INFO_H) return;
      this._scrollInfoPanel(deltaY > 0 ? 1 : -1);
    });
  }

  /** Switch to a tab and re-render the info panel. */
  _setActiveTab(key) {
    this._activeTab = key;

    // Reset scroll whenever the active tab changes (content is completely different)
    this._resetInfoScroll();

    // Update all tab button styles
    for (const [k, btn] of Object.entries(this._tabBtns)) {
      if (k === key) {
        btn.setColor(CLR.amber).setBackgroundColor('#1a2e3e');
      } else {
        btn.setColor(CLR.grey).setBackgroundColor('#0c1e2e');
      }
    }

    this._refreshInfoPanel();
  }

  /** Route to the correct panel content based on active tab and selection. */
  _refreshInfoPanel() {
    if (this._activeTab === 'personnel') {
      this._showPersonnelPanel();
    } else if (this._activeTab === 'log') {
      this._showLogPanel();
    } else if (this._activeTab === 'research') {
      this._showResearchPanel();
    } else {
      // BASE tab: show context-sensitive content
      if (this._selectedCol === null) {
        this._showOverview();
      } else {
        const facility = getGridCell(this._selectedCol, this._selectedRow, getGameState());
        facility ? this._showFacilityDetail(facility) : this._showBuildOptions(this._selectedCol, this._selectedRow);
      }
    }
    // Update scrollbar thumb after every panel render
    this._updateScrollbar();
  }

  /** Destroy all dynamically created info panel items and reset the list. */
  _clearInfoPanel() {
    for (const obj of this._infoPanelItems) {
      if (obj && obj.destroy) obj.destroy();
    }
    this._infoPanelItems = [];
    this._infoPanelMaxY  = INFO_Y + 44;  // reset content-height tracker (NOT scroll pos)
  }

  // Shorthand: create text inside the info panel and track it for cleanup.
  // y is the LOGICAL position (pre-scroll). Rendered at y - scrollY, clipped by mask.
  _infoText(x, y, txt, style) {
    const renderY = y - this._infoPanelScrollY;
    const obj = this.add.text(x, renderY, txt, { ...FONT, ...style });
    if (this._infoPanelMask) obj.setMask(this._infoPanelMask);
    this._infoPanelItems.push(obj);
    if (y > this._infoPanelMaxY) this._infoPanelMaxY = y;
    return obj;
  }

  // x, y are TOP-LEFT corner (not center) — consistent with text layout.
  // y is the LOGICAL position (pre-scroll).
  _infoRect(x, y, w, h, fill, strokeColor) {
    const renderY = y - this._infoPanelScrollY;
    const obj = this.add.rectangle(x + w / 2, renderY + h / 2, w, h, fill)
      .setStrokeStyle(1, strokeColor !== undefined ? strokeColor : CLR.border);
    if (this._infoPanelMask) obj.setMask(this._infoPanelMask);
    this._infoPanelItems.push(obj);
    if (y + h > this._infoPanelMaxY) this._infoPanelMaxY = y + h;
    return obj;
  }

  // Shorthand: create a clickable button-style text and track it.
  // y is the LOGICAL position (pre-scroll). Only interactive when inside the visible clip area.
  _infoButton(x, y, label, enabled, onClick) {
    const renderY = y - this._infoPanelScrollY;
    const color   = enabled ? CLR.amber : CLR.disabled;
    const btn = this.add.text(x, renderY, label, {
      ...FONT, fontSize: '13px', color,
      backgroundColor: enabled ? '#1a2e3e' : '#111a22',
      padding: { x: 12, y: 7 }
    });
    if (this._infoPanelMask) btn.setMask(this._infoPanelMask);
    if (enabled && this._isInPanelView(renderY)) {
      btn.setInteractive();
      btn.on('pointerover', () => btn.setColor('#ffffff'));
      btn.on('pointerout',  () => btn.setColor(CLR.amber));
      btn.on('pointerdown', onClick);
    }
    this._infoPanelItems.push(btn);
    if (y > this._infoPanelMaxY) this._infoPanelMaxY = y;
    return btn;
  }

  // ─── Info panel scroll helpers ────────────────────────────────────────────────

  /** Reset scroll position to top. Call whenever the panel's primary content changes. */
  _resetInfoScroll() {
    this._infoPanelScrollY = 0;
    this._infoPanelMaxY    = INFO_Y + 44;
  }

  /**
   * Scroll the info panel by one step (direction: +1 = down, -1 = up).
   * Re-renders the panel immediately so items appear at the new offset.
   */
  _scrollInfoPanel(direction) {
    const STEP      = 32;
    const visibleH  = INFO_H - 44;
    const contentH  = Math.max(0, this._infoPanelMaxY - (INFO_Y + 44));
    const maxScroll = Math.max(0, contentH - visibleH);

    this._infoPanelScrollY = Math.max(0, Math.min(maxScroll,
      this._infoPanelScrollY + direction * STEP
    ));

    this._refreshInfoPanel();
  }

  /**
   * Update the scrollbar track/thumb visibility and position.
   * Called automatically at the end of every _refreshInfoPanel().
   */
  _updateScrollbar() {
    const visibleH  = INFO_H - 44;
    const contentH  = Math.max(0, this._infoPanelMaxY - (INFO_Y + 44));

    if (contentH <= visibleH + 4) {
      // Content fits — hide the thumb
      this._scrollThumb.setVisible(false);
      return;
    }

    const trackH   = visibleH;
    const trackTop = INFO_Y + 44;
    const thumbH   = Math.max(20, Math.round((visibleH / contentH) * trackH));
    const maxScroll = contentH - visibleH;
    const thumbTop  = trackTop + Math.round((this._infoPanelScrollY / maxScroll) * (trackH - thumbH));

    this._scrollThumb
      .setPosition(INFO_X + INFO_W - 7, thumbTop)
      .setSize(5, thumbH)
      .setOrigin(0.5, 0)
      .setVisible(true);
  }

  /**
   * Returns true if the given RENDERED Y coordinate falls inside the visible
   * clipping window of the info panel. Used to gate button interactivity.
   */
  _isInPanelView(renderY) {
    return renderY >= INFO_Y + 40 && renderY < INFO_Y + INFO_H - 4;
  }

  // ─── Info panel states ────────────────────────────────────────────────────────

  _showOverview() {
    this._clearInfoPanel();

    const state = getGameState();
    let y = INFO_Y + 44;
    const x = INFO_X + 14;

    // Review mode / game-over banner
    if (state.flags?.gameOver) {
      const tier = this._getOutcomeTier(state.flags.finalScore || 0);
      this._infoText(x, y, `GAME COMPLETE — ${tier.label}`, {
        fontSize: '13px', color: tier.color, fontStyle: 'bold'
      });
      y += 20;
      this._infoText(x, y, `Final Score: ${state.flags.finalScore || 0} / 245  ·  Review mode: read-only.`, {
        fontSize: '10px', color: '#888888'
      });
      y += 24;
    }

    this._infoText(x, y, 'HORIZON DIRECTOR\'S BRIEFING', {
      fontSize: '13px', color: CLR.teal
    });
    y += 24;

    this._infoText(x, y,
      `Year ${state.timeline.currentYear} — ${state.timeline.yearsRemaining} years until the Veil arrive.`,
      { fontSize: '12px', color: CLR.white }
    );
    y += 20;

    const eraObj = ERAS.find(e => e.era === state.timeline.currentEra) || ERAS[0];
    this._infoText(x, y, `Era ${state.timeline.currentEra}: ${eraObj.name}`, {
      fontSize: '12px', color: CLR.amber
    });
    y += 28;

    // Personnel summary
    const active = state.personnel.roster.filter(p => p.active);
    this._infoText(x, y, `PERSONNEL  (${active.length} active)`, {
      fontSize: '11px', color: CLR.grey
    });
    y += 18;
    for (const p of active.slice(0, 4)) {
      this._infoText(x + 8, y, `${p.name}  [${p.role.toUpperCase()}]  Sk${p.skillLevel}  Age ${p.age}`, {
        fontSize: '11px', color: CLR.lightGrey
      });
      y += 16;
    }
    if (active.length > 4) {
      this._infoText(x + 8, y, `+ ${active.length - 4} more…`, {
        fontSize: '11px', color: CLR.grey
      });
      y += 16;
    }
    y += 10;

    // Recent event history
    const history = state.events.history.slice(-4);
    if (history.length > 0) {
      this._infoText(x, y, 'RECENT DECISIONS', { fontSize: '11px', color: CLR.grey });
      y += 18;
      for (const h of history) {
        this._infoText(x + 8, y, `[${h.year}] ${h.name}`, {
          fontSize: '11px', color: CLR.lightGrey
        });
        y += 14;
        this._infoText(x + 16, y, `→ ${h.chosenLabel}`, {
          fontSize: '11px', color: CLR.teal
        });
        y += 18;
      }
    }

    y += 10;
    this._infoText(x, y, 'Click a grid cell to build or inspect.', {
      fontSize: '11px', color: CLR.grey
    });
  }

  _showBuildOptions(col, row) {
    this._clearInfoPanel();

    const state     = getGameState();
    const constProj = getConstructionProject(state);
    let y           = INFO_Y + 44;
    const x         = INFO_X + 14;

    this._infoText(x, y, `Cell (${col + 1}, ${row + 1})`, {
      fontSize: '11px', color: CLR.grey
    });
    y += 22;

    // This cell already has an in-progress build project
    const thisUnderConstruction = (
      constProj?.type === 'build' &&
      constProj.col === col &&
      constProj.row === row
    );
    if (thisUnderConstruction) {
      this._infoText(x, y, 'CONSTRUCTION IN PROGRESS', { fontSize: '12px', color: CLR.amber });
      y += 20;
      this._infoText(x, y, constProj.label, { fontSize: '14px', color: CLR.white });
      y += 22;
      this._infoText(x, y, `ETA: Year ${constProj.completesAtYear}`, {
        fontSize: '12px', color: CLR.teal
      });
      y += 22;

      // Rush button
      const remaining = constProj.completesAtYear - state.timeline.currentYear;
      const rushCost  = Math.max(100, Math.ceil(remaining * 60));
      const canRush   = state.resources.funding.current >= rushCost;
      this._infoText(x, y, `Rush cost: ${rushCost} Funding (saves ~${Math.floor(remaining / 2)} yrs)`, {
        fontSize: '11px', color: canRush ? CLR.white : CLR.grey
      });
      y += 20;
      this._infoButton(x, y, canRush ? '[ RUSH CONSTRUCTION ]' : 'INSUFFICIENT FUNDS TO RUSH', canRush,
        () => this._onRush()
      );
      return;
    }

    // Construction slot busy with a different project
    if (hasPendingConstruction(state)) {
      this._infoText(x, y, 'CONSTRUCTION SLOT BUSY', { fontSize: '12px', color: CLR.amber });
      y += 20;
      this._infoText(x, y, `${constProj.label} — ETA Year ${constProj.completesAtYear}`, {
        fontSize: '11px', color: CLR.lightGrey, wordWrap: { width: INFO_W - 28 }
      });
      y += 18;
      this._infoText(x, y, 'Wait for current project to complete before building here.', {
        fontSize: '11px', color: CLR.grey, wordWrap: { width: INFO_W - 28 }
      });
      return;
    }

    this._infoText(x, y, `Funding available: ${Math.floor(state.resources.funding.current)}`, {
      fontSize: '12px', color: CLR.white
    });
    y += 26;

    for (const type of ALL_FACILITY_TYPES) {
      const def        = getFacilityDef(type);
      const affordable = canAffordBuild(type, state);

      // Row 1: name (left) + compact BUILD button (right) — ~16px
      this._infoText(x, y, def.name.toUpperCase(), {
        fontSize: '11px', color: affordable ? CLR.teal : CLR.grey
      });
      this._infoButton(
        INFO_X + INFO_W - 82, y - 3,
        affordable ? '[ BUILD ]' : '[  ×  ]',
        affordable,
        () => this._onBuild(type, col, row)
      );
      y += 16;

      // Row 2: cost · time · output — ~16px
      const rateStr = Object.entries(def.resourceRates)
        .map(([k, v]) => `+${v} ${RATE_LABELS[k] || k}/yr`)
        .join('  ') || 'Passive unlock';
      this._infoText(x + 8, y,
        `${def.buildCostFunding}f · ${def.buildCostYears.min}–${def.buildCostYears.max}yrs · ${rateStr}`,
        { fontSize: '10px', color: affordable ? CLR.lightGrey : CLR.grey, wordWrap: { width: INFO_W - 100 } }
      );
      y += 18;
    }
  }

  _showFacilityDetail(facility) {
    this._clearInfoPanel();

    const state  = getGameState();
    const def    = getFacilityDef(facility.type);
    let y        = INFO_Y + 44;
    const x      = INFO_X + 14;

    // Facility name + level
    this._infoText(x, y, facility.name.toUpperCase(), {
      fontSize: '16px', color: CLR.amber
    });
    y += 24;
    this._infoText(x, y, `Level ${facility.level} / ${def.maxLevel}`, {
      fontSize: '12px', color: CLR.teal
    });
    y += 22;

    // Description
    this._infoText(x, y, def.description, {
      fontSize: '11px', color: CLR.white, wordWrap: { width: INFO_W - 28 }
    });
    y += 48;

    // Built year
    this._infoText(x, y, `Established Year ${facility.builtYear}`, {
      fontSize: '11px', color: CLR.grey
    });
    y += 22;

    // Current output
    this._infoText(x, y, 'CURRENT OUTPUT', { fontSize: '11px', color: CLR.grey });
    y += 18;
    this._infoText(x + 8, y, formatFacilityRates(facility), {
      fontSize: '13px', color: CLR.green
    });
    y += 28;

    // ── Condition section ──────────────────────────────────────────────────────
    const condition = facility.condition ?? 100;
    const condBarFilled = Math.round(condition / 10);
    const condBar = '█'.repeat(condBarFilled) + '░'.repeat(10 - condBarFilled);
    const condColor = condition < 50 ? CLR.red : condition < 80 ? CLR.amber : CLR.green;

    this._infoText(x, y, `CONDITION  ${Math.round(condition)}%  [${condBar}]`, {
      fontSize: '11px', color: condColor
    });

    if (condition < 99) {
      const maintCost = Math.max(50, Math.ceil((100 - condition) * 3));
      const canMaint  = state.resources.funding.current >= maintCost;
      this._infoButton(x + 238, y - 4,
        canMaint ? `[ MAINTAIN ${maintCost}f ]` : `[ LOW FUNDS ]`,
        canMaint,
        () => this._onMaintain(facility.id)
      );
    }
    y += 24;

    // Next level output (if upgradeable)
    if (facility.level < def.maxLevel) {
      this._infoText(x, y, 'AT NEXT LEVEL', { fontSize: '11px', color: CLR.grey });
      y += 18;
      // Simulate level+1 output by doubling per-level rates
      const nextRates = Object.entries(def.resourceRates)
        .map(([k, v]) => `+${v * (facility.level + 1)} ${k}/yr`)
        .join('  ') || 'Passive unlock';
      this._infoText(x + 8, y, nextRates, {
        fontSize: '13px', color: CLR.teal
      });
      y += 28;

      // Check for in-progress upgrade on this facility
      const constProj    = getConstructionProject(state);
      const upgradeInProg = constProj?.type === 'upgrade' && constProj.facilityId === facility.id;
      const slotBusy      = hasPendingConstruction(state) && !upgradeInProg;

      if (upgradeInProg) {
        this._infoText(x, y, 'UPGRADE IN PROGRESS', { fontSize: '12px', color: CLR.amber });
        y += 20;
        this._infoText(x, y, `ETA: Year ${constProj.completesAtYear}`, {
          fontSize: '12px', color: CLR.teal
        });
        y += 24;
        this._infoText(x, y, 'Advance time to complete the upgrade.', {
          fontSize: '11px', color: CLR.grey
        });
        y += 24;
      } else {
        // Upgrade cost
        const affordable = canAffordUpgrade(facility.id, state);
        this._infoText(x, y,
          `Upgrade cost: ${def.upgradeCostFunding} funding`,
          { fontSize: '12px', color: affordable ? CLR.white : CLR.grey }
        );
        y += 22;

        let btnLabel;
        if (slotBusy)     btnLabel = 'CONSTRUCTION SLOT BUSY';
        else if (affordable) btnLabel = 'QUEUE UPGRADE';
        else                 btnLabel = 'UPGRADE — INSUFFICIENT FUNDS';

        this._infoButton(
          x, y, btnLabel,
          affordable && !slotBusy,
          () => this._onUpgrade(facility.id)
        );
        y += 40;
      }
    } else {
      this._infoText(x, y, 'MAX LEVEL REACHED', {
        fontSize: '12px', color: CLR.amber
      });
      y += 28;
    }

    // ── Covert Operations (Field Operations Center only) ─────────────────
    if (facility.type === 'field_ops_center') {
      y += 10;
      this._infoText(x, y, 'COVERT OPERATIONS', { fontSize: '11px', color: CLR.grey });
      y += 18;

      const activeOp = state.projects?.operations;
      if (activeOp) {
        this._infoText(x + 8, y, `IN PROGRESS: ${activeOp.label}`, {
          fontSize: '11px', color: CLR.teal
        });
        y += 16;
        this._infoText(x + 8, y, `ETA: Year ${activeOp.completesAtYear}`, {
          fontSize: '11px', color: CLR.teal
        });
        y += 20;
      } else {
        // Show 3 randomly sampled era-appropriate missions; resample on era change
        const era = state.timeline.currentEra;
        if (!this._sampledOpIds || this._sampledOpsEra !== era) {
          this._resampleOperations(era);
        }
        const missions = this._sampledOpIds
          .map(id => getOperationDef(id))
          .filter(Boolean);

        for (const op of missions) {
          const canLaunch = canQueueOperation(op.id, state);
          // Row 1: name + LAUNCH button
          this._infoText(x + 8, y, op.name, {
            fontSize: '11px', color: canLaunch ? CLR.white : CLR.grey
          });
          this._infoButton(INFO_X + INFO_W - 84, y - 3,
            canLaunch ? '[ LAUNCH ]' : '[  ×  ]', canLaunch,
            () => this._onLaunchOperation(op.id)
          );
          y += 15;
          // Row 2: intel cost · time · success chance
          this._infoText(x + 8, y,
            `${op.intelCost} Intel · ${op.yearRange.min}–${op.yearRange.max} yrs · ${Math.round(op.successChance * 100)}% success`,
            { fontSize: '9px', color: CLR.grey }
          );
          y += 18;
        }

        // Reroll button — resample the 3 visible missions (costs 10 Intel)
        const rerollCost = 10;
        const canReroll  = state.resources.intel.current >= rerollCost;
        this._infoButton(x + 8, y + 4, canReroll ? `[ REROLL MISSIONS — ${rerollCost} Intel ]` : '[ REROLL — NEED 10 INTEL ]', canReroll,
          () => {
            const st = getGameState();
            if (st.resources.intel.current >= rerollCost) {
              st.resources.intel.current = Math.max(0, st.resources.intel.current - rerollCost);
              this._resampleOperations(st.timeline.currentEra);
              this._refreshHUD();
              this._refreshInfoPanel();
            }
          }
        );
        y += 30;
      }
    }

    // ── Assigned Personnel ───────────────────────────────────────────────────
    y += 6;
    const assigned = facility.assignedPersonnel
      .map(id => state.personnel.roster.find(p => p.id === id && p.active))
      .filter(Boolean);

    this._infoText(x, y, `ASSIGNED STAFF  (${assigned.length})`, {
      fontSize: '11px', color: CLR.grey
    });
    y += 16;

    // Show assigned staff with UNASSIGN buttons
    for (const p of assigned.slice(0, 3)) {
      this._infoText(x + 8, y, `${p.name}  [${p.role.toUpperCase().slice(0, 3)}]  Sk${p.skillLevel}`, {
        fontSize: '11px', color: CLR.lightGrey
      });
      const _uRenderY = y - this._infoPanelScrollY;
      const unassignBtn = this.add.text(x + INFO_W - 90, _uRenderY, '[-REMOVE]', {
        ...FONT, fontSize: '10px', color: CLR.grey,
        backgroundColor: '#0c1620', padding: { x: 4, y: 2 }
      });
      if (this._infoPanelMask) unassignBtn.setMask(this._infoPanelMask);
      if (this._isInPanelView(_uRenderY)) {
        unassignBtn.setInteractive();
        unassignBtn.on('pointerover', () => unassignBtn.setColor(CLR.red));
        unassignBtn.on('pointerout',  () => unassignBtn.setColor(CLR.grey));
        unassignBtn.on('pointerdown', () => {
          const result = unassignPersonnel(p.id, facility.id, getGameState());
          if (result.success) {
            recalculateRates(getGameState());
            this._refreshHUD();
            this._refreshInfoPanel();
          }
        });
      }
      this._infoPanelItems.push(unassignBtn);
      y += 18;
    }

    if (assigned.length === 0) {
      this._infoText(x + 8, y, 'No staff assigned.', { fontSize: '11px', color: CLR.grey });
      y += 18;
    }

    // Show up to 3 unassigned active personnel with ASSIGN buttons
    const allAssignedIds = state.facilities.built.flatMap(f => f.assignedPersonnel);
    const available = state.personnel.roster.filter(
      p => p.active && !allAssignedIds.includes(p.id)
    ).slice(0, 3);

    if (available.length > 0) {
      this._infoText(x + 8, y, '— available to assign —', { fontSize: '10px', color: CLR.grey });
      y += 16;
      for (const p of available) {
        this._infoText(x + 8, y, `${p.name}  [${p.role.toUpperCase().slice(0, 3)}]  Sk${p.skillLevel}`, {
          fontSize: '11px', color: CLR.grey
        });
        const _aRenderY = y - this._infoPanelScrollY;
        const assignBtn = this.add.text(x + INFO_W - 80, _aRenderY, '[ASSIGN]', {
          ...FONT, fontSize: '10px', color: CLR.amber,
          backgroundColor: '#0c1620', padding: { x: 4, y: 2 }
        });
        if (this._infoPanelMask) assignBtn.setMask(this._infoPanelMask);
        if (this._isInPanelView(_aRenderY)) {
          assignBtn.setInteractive();
          assignBtn.on('pointerover', () => assignBtn.setColor('#ffffff'));
          assignBtn.on('pointerout',  () => assignBtn.setColor(CLR.amber));
          assignBtn.on('pointerdown', () => {
            const result = assignPersonnel(p.id, facility.id, getGameState());
            if (result.success) {
              recalculateRates(getGameState());
              this._refreshHUD();
              this._refreshInfoPanel();
            }
          });
        }
        this._infoPanelItems.push(assignBtn);
        y += 18;
      }
    }
  }

  // ─── Pixel portrait renderer ──────────────────────────────────────────────────

  /**
   * Draws a 32×32 moody side-lit pixel portrait.
   * Warm amber figure against cool dark background — inspired by low-res scan aesthetic.
   * Returns the graphics object (caller must push to _infoPanelItems).
   */
  _drawPersonnelPortrait(x, y, person) {
    // Deterministic hash from name for visual variety
    let nameHash = 0;
    for (let i = 0; i < person.name.length; i++) nameHash = (nameHash * 31 + person.name.charCodeAt(i)) | 0;
    const h = Math.abs(nameHash);

    // Each "macro pixel" is 4×4 — gives an 8×8 logical grid in 32×32px
    const P = 4;
    const g = this.add.graphics();

    // ── Palette ──────────────────────────────────────────────────────────────
    // 12 distinct dark background pairs — picked by hash, independent of role
    const BG_OPTIONS = [
      [0x071420, 0x0c1e30],   // deep navy
      [0x071428, 0x0a1e38],   // midnight blue
      [0x0a0a20, 0x141428],   // dark indigo
      [0x0a0718, 0x140e28],   // deep violet
      [0x071414, 0x0c2020],   // dark teal
      [0x060f18, 0x0d1a28],   // steel night
      [0x0c0c0c, 0x181818],   // near-black
      [0x100710, 0x1e0e1e],   // dark plum
      [0x080f08, 0x101810],   // dark forest
      [0x100c08, 0x201810],   // dark charcoal-brown
      [0x0a0610, 0x160c20],   // dark slate-purple
      [0x060a10, 0x101828],   // abyss blue
    ];
    const bgPalette = BG_OPTIONS[(h >> 8) % BG_OPTIONS.length];

    // 10 human skin tone sets across the full range — moody side-lit
    const FIGURE_PALETTES = [
      { lit: 0xe07830, mid: 0xb05820, shd: 0x582808, hi: 0xf09848 }, // warm amber
      { lit: 0xc86830, mid: 0xa04820, shd: 0x4a2010, hi: 0xe08840 }, // rust-brown
      { lit: 0xd07028, mid: 0xa85018, shd: 0x502408, hi: 0xec9040 }, // burnt orange
      { lit: 0xb86030, mid: 0x904020, shd: 0x441e0c, hi: 0xd08040 }, // terracotta
      { lit: 0xd4a870, mid: 0xb08050, shd: 0x603818, hi: 0xecc890 }, // light tan
      { lit: 0x9a6840, mid: 0x784830, shd: 0x3a2010, hi: 0xb88050 }, // medium brown
      { lit: 0x7a4828, mid: 0x5a3018, shd: 0x280e04, hi: 0x9a6038 }, // deep brown
      { lit: 0xa08850, mid: 0x786030, shd: 0x382810, hi: 0xc8b070 }, // antique gold
      { lit: 0xc89060, mid: 0xa06840, shd: 0x502c10, hi: 0xe0b080 }, // warm beige
      { lit: 0x885030, mid: 0x663820, shd: 0x30180a, hi: 0xa87040 }, // dark warm brown
    ];
    const wp = FIGURE_PALETTES[h % FIGURE_PALETTES.length];

    // 10 hair options — from near-black to dark warm/cool tones
    const HAIR_OPTIONS = [
      0x100806, 0x1c0e08, 0x0c0c10, 0x181208,
      0x080810, 0x140c04, 0x0e0e0e, 0x160810,
      0x0c1008, 0x181006
    ];
    const HAIR = HAIR_OPTIONS[(h >> 4) % HAIR_OPTIONS.length];

    // Eye accent — small bright glint (role-tinted)
    const EYE_GLINT = { scientist: 0x4ecdc4, engineer: 0x6090d0, agent: 0xe04040, politician: 0xd4b040 };
    const eyeGlint = EYE_GLINT[person.role] || 0x4ecdc4;

    // ── Portrait grid — 8 cols × 8 rows, each cell is P×P px ─────────────
    // Side-lit: left side in shadow (shd/mid), right side in lit/highlight
    // B=bg, D=dark-bg-variant, H=hair, S=shadow-face, M=mid-face, L=lit-face, K=highlight, E=eye-shadow, G=eye-glint, N=neck
    const B=0, D=1, H=2, S=3, M=4, L=5, K=6, E=7, G=8, N=9;
    const grid = [
      [B, B, D, H, H, D, B, B],   // row 0 — top bg + hair crown
      [B, D, H, H, H, H, D, B],   // row 1 — hair
      [B, H, H, M, L, H, D, B],   // row 2 — hairline / upper face
      [D, H, S, M, L, K, H, B],   // row 3 — upper face (shadow left, lit right)
      [D, S, E, M, L, K, H, B],   // row 4 — eye row
      [D, S, S, M, L, L, D, B],   // row 5 — cheek / nose
      [B, D, S, N, M, L, D, B],   // row 6 — mouth / chin
      [B, B, D, S, N, D, B, B],   // row 7 — neck / bottom
    ];

    // Vary the grid slightly with name hash — flip lit/shadow side for half the roster
    const flipLR = (h >> 6) % 2 === 1;

    const COLORS = [
      bgPalette[0],          // 0 B  dark bg
      bgPalette[1],          // 1 D  slightly lighter bg
      HAIR,                  // 2 H  hair
      wp.shd,                // 3 S  deep shadow face
      wp.mid,                // 4 M  mid face
      wp.lit,                // 5 L  lit face
      wp.hi,                 // 6 K  highlight
      0x1a0808,              // 7 E  eye socket dark
      eyeGlint,              // 8 G  eye glint (unused in grid — drawn separately)
      wp.mid,                // 9 N  neck (same as mid)
    ];

    // Draw background fill first
    g.fillStyle(bgPalette[0], 1);
    g.fillRect(x, y, 32, 32);

    // Draw each macro pixel
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const actualCol = flipLR ? (7 - col) : col;
        const colorIdx  = grid[row][actualCol];
        const color     = COLORS[colorIdx];
        g.fillStyle(color, 1);
        g.fillRect(x + col * P, y + row * P, P, P);
      }
    }

    // Eye glint — 2×2 bright pixel on the lit side of eye row
    const glintCol = flipLR ? 2 : 5;
    g.fillStyle(eyeGlint, 0.9);
    g.fillRect(x + glintCol * P, y + 4 * P, 2, 2);

    // Subtle scanline overlay — every other row darkened slightly
    g.fillStyle(0x000000, 0.15);
    for (let row = 0; row < 8; row += 2) {
      g.fillRect(x, y + row * P + P - 1, 32, 1);
    }

    // Border — thin, role-coloured
    const BORDER_CLR = { scientist: 0x2a5a58, engineer: 0x284468, agent: 0x4a2018, politician: 0x4a4010 };
    g.lineStyle(1, BORDER_CLR[person.role] || 0x1e3a50, 1);
    g.strokeRect(x, y, 32, 32);

    return g;
  }

  // ─── Personnel panel ─────────────────────────────────────────────────────────

  _showPersonnelPanel() {
    this._clearInfoPanel();

    const state  = getGameState();
    const x      = INFO_X + 14;
    let y        = INFO_Y + 44;

    const active  = state.personnel.roster.filter(p => p.active);
    const retired = state.personnel.roster.filter(p => !p.active);

    const hasAcademy = state.facilities.built.some(f => f.type === 'personnel_academy');

    // Header
    this._infoText(x, y, `ACTIVE PERSONNEL  (${active.length})`, {
      fontSize: '12px', color: CLR.teal
    });
    y += 6;

    if (!hasAcademy) {
      this._infoText(x, y + 14, 'Build a Personnel Academy to enable auto-recruitment.', {
        fontSize: '10px', color: CLR.grey, wordWrap: { width: INFO_W - 28 }
      });
      y += 28;
    } else {
      const academy = state.facilities.built.find(f => f.type === 'personnel_academy');
      const interval = 6 - academy.level;
      const nextIn   = interval - ((state.timeline.currentYear - state.personnel.lastRecruitYear) % interval);
      this._infoText(x, y + 14, `Academy Lv${academy.level} — next recruit in ~${nextIn} yrs`, {
        fontSize: '10px', color: CLR.grey
      });
      y += 28;
    }

    // Role colour map
    const ROLE_CLR = { scientist: CLR.teal, engineer: '#7ab4e0', agent: '#e09040', politician: CLR.amber };

    // Active roster
    for (const p of active) {
      const roleColor = ROLE_CLR[p.role] || CLR.white;
      const rowTop = y;

      // Portrait (28×28) — push to _infoPanelItems so it gets cleaned up
      const portrait = this._drawPersonnelPortrait(x, y, p);
      this._infoPanelItems.push(portrait);

      const tx = x + 38;  // text starts after 32px portrait + gap

      // Name + role badge on one line
      this._infoText(tx, y + 2, `${p.name}`, { fontSize: '12px', color: roleColor });
      this._infoText(tx + INFO_W - 150, y + 2, `[${p.role.toUpperCase()}]`, {
        fontSize: '10px', color: roleColor
      });
      y += 16;

      // Skill + age + specialization
      const stressStr = p.role === 'agent' ? `  Stress:${p.stress}%` : '';
      this._infoText(tx, y, `Sk${p.skillLevel}  Age ${p.age}  ${p.specialization}${stressStr}`, {
        fontSize: '10px', color: CLR.lightGrey
      });
      y += 14;

      // Resource contribution + assignment bonus
      const contrib = this._getPersonContribStr(p, state);
      if (contrib) {
        this._infoText(tx, y, `⊕ ${contrib}`, { fontSize: '10px', color: CLR.teal });
      }
      // Ensure we advance at least to cover the portrait height
      y = Math.max(y + 14, rowTop + 36);
    }

    if (active.length === 0) {
      this._infoText(x + 8, y, 'No active personnel.', { fontSize: '11px', color: CLR.grey });
      y += 20;
    }

    // Retired section (compact)
    if (retired.length > 0) {
      y += 6;
      this._infoText(x, y, `RETIRED  (${retired.length})`, { fontSize: '11px', color: CLR.grey });
      y += 16;
      for (const p of retired.slice(-4)) { // show last 4 retirees
        this._infoText(x + 8, y, `${p.name}  — retired ${p.yearRetired}`, {
          fontSize: '10px', color: CLR.grey
        });
        y += 14;
      }
    }
  }

  // ─── Log panel ────────────────────────────────────────────────────────────────

  _showLogPanel() {
    this._clearInfoPanel();

    const state = getGameState();
    const x     = INFO_X + 14;
    let y       = INFO_Y + 44;

    this._infoText(x, y, 'MISSION LOG', { fontSize: '12px', color: CLR.teal });
    y += 22;

    // Build a combined, sorted list from both sources
    const entries = [];

    // Event history
    for (const h of state.events.history) {
      entries.push({ year: h.year, kind: 'event', data: h });
    }

    // Activity log (research, construction)
    for (const a of (state.activityLog || [])) {
      entries.push({ year: a.year, kind: a.type, data: a });
    }

    // Sort most recent first
    entries.sort((a, b) => b.year - a.year);

    if (entries.length === 0) {
      this._infoText(x, y, 'No log entries yet.', { fontSize: '11px', color: CLR.grey });
      return;
    }

    const TYPE_CLR = { event: CLR.amber, research: '#7ab4e0', construction: CLR.green };
    const TYPE_LBL = { event: 'EVENT', research: 'RESEARCH', construction: 'BUILD' };

    for (const entry of entries.slice(0, 14)) {
      const clr = TYPE_CLR[entry.kind] || CLR.white;
      const lbl = TYPE_LBL[entry.kind] || entry.kind.toUpperCase();

      if (entry.kind === 'event') {
        const h = entry.data;
        this._infoText(x, y, `[${h.year}]`, { fontSize: '10px', color: CLR.grey });
        this._infoText(x + 42, y, `${lbl}`, { fontSize: '10px', color: clr });
        this._infoText(x + 90, y, `${h.name}`, { fontSize: '10px', color: CLR.white, wordWrap: { width: INFO_W - 110 } });
        y += 15;
        this._infoText(x + 14, y, `→ ${h.chosenLabel}  ${h.success ? '✓' : '✗'}`, { fontSize: '10px', color: clr });
        y += 13;
        const efxParts = Object.entries(h.effects || {}).map(([k, v]) => `${v >= 0 ? '+' : ''}${v} ${k}`);
        if (efxParts.length > 0) {
          this._infoText(x + 14, y, efxParts.join('  '), { fontSize: '9px', color: CLR.grey, wordWrap: { width: INFO_W - 36 } });
          y += 13;
        }
      } else {
        const a = entry.data;
        this._infoText(x, y, `[${a.year}]`, { fontSize: '10px', color: CLR.grey });
        this._infoText(x + 42, y, `${lbl}`, { fontSize: '10px', color: clr });
        this._infoText(x + 90, y, `${a.text}`, { fontSize: '10px', color: CLR.white, wordWrap: { width: INFO_W - 110 } });
        y += 15;
      }

      y += 5;
    }
  }

  // ─── Research panel ───────────────────────────────────────────────────────────

  _showResearchPanel() {
    this._clearInfoPanel();

    const state = getGameState();
    const x0    = INFO_X + 12;
    const w     = INFO_W - 24;
    let y       = INFO_Y + 44;

    // ── Branch sub-tab row ──────────────────────────────────────────────────
    const branches = ['propulsion', 'weapons', 'bio', 'capstone'];
    const bLabels  = ['PROPULSION', 'WEAPONS', 'BIO-DEF', 'CAPSTONE'];
    const bw = Math.floor((w - 6) / 4);

    branches.forEach((branch, i) => {
      const bx     = x0 + i * (bw + 2);
      const active = (this._researchBranch === branch);
      this._infoRect(bx, y, bw, 22, active ? 0x1a2e4a : 0x0c1620, active ? 0x2255aa : CLR.border);
      const lbl = this._infoText(bx, y + 4, bLabels[i], {
        fontSize: '10px',
        color:      active ? CLR.amber : CLR.grey,
        fixedWidth: bw,
        align:      'center'
      });
      // Make label clickable (rect behind it intercepts too via pointer, but
      // text objects need separate interactive setup)
      lbl.setInteractive();
      lbl.on('pointerover', () => { if (!active) lbl.setColor(CLR.white); });
      lbl.on('pointerout',  () => { if (!active) lbl.setColor(CLR.grey);  });
      lbl.on('pointerdown', () => {
        this._researchBranch = branch;
        this._showResearchPanel();
      });
    });
    y += 28;

    // ── Active research indicator ────────────────────────────────────────────
    const ip = state.research.inProgress;
    if (ip) {
      const ipNode = getNodeDef(ip.nodeId);
      this._infoRect(x0, y, w, 36, 0x0c1e3a, 0x2255aa);
      this._infoText(x0 + 8, y + 4, 'IN PROGRESS', { fontSize: '10px', color: CLR.grey });
      this._infoText(x0 + 8, y + 18, ipNode ? ipNode.name : ip.nodeId, {
        fontSize: '12px', color: CLR.teal
      });
      this._infoText(x0 + w - 8, y + 18, `ETA ${ip.completesAtYear}`, {
        fontSize: '10px', color: CLR.teal, fixedWidth: 90, align: 'right'
      });
      y += 42;
    }

    // ── Node list for current branch ─────────────────────────────────────────
    const branchNodes = ALL_NODES.filter(n => n.branch === this._researchBranch);

    if (branchNodes.length === 0) {
      this._infoText(x0, y, 'No nodes in this branch.', { fontSize: '11px', color: CLR.grey });
      return;
    }

    for (const node of branchNodes) {
      const done   = isCompleted(node.id, state);
      const avail  = isAvailable(node.id, state);
      const inProg = isInProgress(node.id, state);
      const hasSP  = state.resources.sp.current >= node.spCost;

      // Row height depends on whether the research button fits
      const rowH = (avail && !ip) ? 64 : 44;

      const bgColor = done ? 0x0a1e0a : inProg ? 0x0c1e3a : avail ? 0x0c1828 : 0x0c0e14;
      this._infoRect(x0, y, w, rowH, bgColor);

      // Node name
      const nameColor = done ? CLR.green : inProg ? CLR.teal : avail ? CLR.white : CLR.grey;
      this._infoText(x0 + 8, y + 6, node.name, { fontSize: '12px', color: nameColor });

      // Status badge (right side)
      const statusLabel = done   ? '✓ DONE'
                        : inProg ? 'IN PROG'
                        : avail  ? `${node.spCost} SP`
                        :          'LOCKED';
      const statusColor = done ? CLR.green : inProg ? CLR.teal : avail ? CLR.amber : CLR.grey;
      this._infoText(x0 + w - 8, y + 6, statusLabel, {
        fontSize: '11px', color: statusColor, fixedWidth: 90, align: 'right'
      });

      // Effects summary — always starts with SP cost so it's visible in every state
      const efxParts = [];
      for (const [k, v] of Object.entries(node.effects)) {
        efxParts.push(`+${v} ${RATE_LABELS[k] || k}`);
      }
      for (const [k, v] of Object.entries(node.rateEffects)) {
        efxParts.push(`+${v} ${RATE_LABELS[k] || k}/yr`);
      }
      const efxStr = efxParts.join(' · ');
      this._infoText(x0 + 8, y + 22, `Cost: ${node.spCost} SP  ${efxStr || ''}`, {
        fontSize: '10px', color: CLR.grey, wordWrap: { width: w - 16 }
      });

      // Research button (only if available, not in progress, and no other research active)
      if (avail && !ip) {
        this._infoButton(
          x0 + 8, y + 38,
          hasSP ? `[ RESEARCH ]` : `[ NEED ${node.spCost} SP ]`,
          hasSP,
          () => this._doResearch(node.id)
        );
      }

      y += rowH + 4;
    }

    // Capstone prerequisites note
    if (this._researchBranch === 'capstone') {
      y += 6;
      this._infoText(x0, y,
        'Requires T4 of all three branches:\nOrbital Platforms + Planetary Shield Array + Neural Integration',
        { fontSize: '10px', color: CLR.grey, wordWrap: { width: w }, lineSpacing: 3 }
      );
    }
  }

  _doResearch(nodeId) {
    const state    = getGameState();
    const yearCost = rollActionCost('research_node');
    const result   = startResearch(nodeId, state, yearCost);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    const eta = state.research.inProgress?.completesAtYear ?? '?';
    this._appendNotice(
      `Research queued: ${result.node.name} — ETA Year ${eta} (${yearCost} yrs).`
    );

    this._refreshProjectStrip();
    this._refreshHUD();
    this._refreshInfoPanel();
  }

  // ─── Build / Upgrade handlers ─────────────────────────────────────────────────

  _onBuild(type, col, row) {
    const state  = getGameState();
    const result = queueConstruction(type, col, row, state);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    recalculateRates(state);
    this._appendNotice(
      `${result.label} queued at (${col + 1},${row + 1}) — ETA Year ${result.completesAtYear} (${result.yearCost} yrs).`
    );

    this._refreshProjectStrip();
    this._clearSelection();
    this._refreshGrid();
    this._refreshHUD();
  }

  _onUpgrade(facilityId) {
    const state  = getGameState();
    const result = queueUpgrade(facilityId, state);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    this._appendNotice(
      `${result.label} queued — ETA Year ${result.completesAtYear} (${result.yearCost} yrs).`
    );

    this._refreshProjectStrip();
    this._refreshGrid();
    this._refreshHUD();
    this._refreshInfoPanel();
  }

  /** Randomly sample 3 era-eligible operations and cache the IDs. */
  _resampleOperations(era) {
    const sampled       = sampleOperations(era, 3);
    this._sampledOpIds  = sampled.map(op => op.id);
    this._sampledOpsEra = era;
  }

  _onLaunchOperation(id) {
    const state  = getGameState();
    const result = queueOperation(id, state);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    // After launching, the slot is busy — resample so fresh options are ready next time
    this._sampledOpIds = null;

    this._appendNotice(
      `Operation launched: ${result.label} — ETA Year ${result.completesAtYear} (${result.yearCost} yrs).`
    );

    this._refreshProjectStrip();
    this._refreshHUD();
    this._refreshInfoPanel();
  }

  _onRush() {
    const state  = getGameState();
    const result = rushConstruction(state);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    this._appendNotice(
      `Construction rushed (${result.rushCost} funding) — new ETA: Year ${result.newETA} (${result.reduction} yrs saved).`
    );

    this._refreshProjectStrip();
    this._refreshHUD();
    this._refreshInfoPanel();
  }

  _onMaintain(facilityId) {
    const state  = getGameState();
    const result = maintainFacility(facilityId, state);

    if (!result.success) {
      this._appendNotice(result.reason);
      return;
    }

    recalculateRates(state);
    this._appendNotice(`Facility maintained (${result.cost} Funding) — condition restored to 100%.`);
    this._refreshHUD();
    this._refreshInfoPanel();
    this._refreshGrid();
  }

  /**
   * Returns a formatted string of what a personnel member contributes per year,
   * including any facility assignment bonus.
   */
  _getPersonContribStr(person, state) {
    const parts = [];

    switch (person.role) {
      case 'scientist':
        parts.push(`+${person.skillLevel * 2} SP/yr`);
        break;
      case 'agent':
        parts.push(`+${person.skillLevel} Intel/yr`);
        break;
      case 'politician':
        parts.push(`+${(person.skillLevel * 0.5).toFixed(1)} Morale/yr`);
        break;
      // engineers contribute only via facility assignment — no baseline
    }

    // Facility assignment bonus
    const assgn = state.facilities.built.find(f => f.assignedPersonnel.includes(person.id));
    if (assgn) {
      const def = getFacilityDef(assgn.type);
      if (def?.resourceRates) {
        const rates = Object.entries(def.resourceRates);
        if (rates.length > 0) {
          const shortName = assgn.name.replace(' Alpha', '').replace(' Center', '');
          const bonStr = rates
            .map(([k, v]) => `+${(v * person.skillLevel * 0.2).toFixed(1)} ${RATE_LABELS[k] || k}/yr`)
            .join(' ');
          parts.push(`→ ${shortName}: ${bonStr}`);
        }
      }
    }

    return parts.join('  ');
  }

  // ─── Operation result modal ───────────────────────────────────────────────────

  _buildOperationResultModal() {
    const W = 1280, H = 720;
    const pW = 580, pH = 340;
    const pX = (W - pW) / 2, pY = (H - pH) / 2;

    this._opResultModal = this.add.container(0, 0).setVisible(false).setDepth(11);

    // Dim overlay
    const dim = this.add.rectangle(W / 2, H / 2, W, H, 0x000000, 0.65);
    this._opResultModal.add(dim);

    // Panel
    const panel = this.add.rectangle(pX + pW / 2, pY + pH / 2, pW, pH, CLR.panel)
      .setStrokeStyle(2, CLR.border);
    this._opResultModal.add(panel);

    // Text refs (populated by _showOperationResult)
    this._opResHeader  = this.add.text(pX + 22, pY + 18, '', { ...FONT, fontSize: '11px', color: CLR.grey });
    this._opResTitle   = this.add.text(pX + 22, pY + 36, '', { ...FONT, fontSize: '17px', color: CLR.amber });
    this._opResStatus  = this.add.text(pX + 22, pY + 66, '', { ...FONT, fontSize: '14px', color: CLR.white });
    this._opResEffects = this.add.text(pX + 22, pY + 100, '', {
      ...FONT, fontSize: '12px', color: CLR.teal,
      wordWrap: { width: pW - 44 }, lineSpacing: 5
    });

    // Acknowledge button
    this._opResAckBtn = this.add.text(pX + pW / 2 - 65, pY + pH - 58, '[ ACKNOWLEDGE ]', {
      ...FONT, fontSize: '14px', color: CLR.amber,
      backgroundColor: '#1a2e3e', padding: { x: 14, y: 8 }
    }).setInteractive();
    this._opResAckBtn.on('pointerover', () => this._opResAckBtn.setColor('#ffffff'));
    this._opResAckBtn.on('pointerout',  () => this._opResAckBtn.setColor(CLR.amber));
    this._opResAckBtn.on('pointerdown', () => {
      this._opResultModal.setVisible(false);
      this._refreshHUD();
      this._refreshProjectStrip();
      this._refreshInfoPanel();
    });

    this._opResultModal.add([
      this._opResHeader, this._opResTitle, this._opResStatus,
      this._opResEffects, this._opResAckBtn
    ]);
  }

  _showOperationResult(op) {
    if (!this._opResultModal) return;
    const state = getGameState();

    this._opResHeader.setText(`COVERT OPERATION  —  YEAR ${state.timeline.currentYear}`);
    this._opResTitle.setText(op.label.toUpperCase());

    if (op.success) {
      this._opResStatus.setText('✓  OPERATION SUCCESSFUL').setColor(CLR.green);
    } else {
      this._opResStatus.setText('✗  OPERATION FAILED').setColor(CLR.red);
    }

    // Build effects text
    const efxEntries = Object.entries(op.effects || {});
    let effectsText = '';

    if (efxEntries.length > 0) {
      const label = op.success ? 'GAINS:' : 'CONSEQUENCES:';
      const lines = efxEntries.map(([k, v]) => {
        const sign = v >= 0 ? '+' : '';
        const col  = v >= 0 ? '  ' : '  ';  // spacing; color is applied to the whole text
        return `  ${sign}${v} ${RATE_LABELS[k] || k}`;
      }).join('\n');
      effectsText = `${label}\n${lines}`;
    } else {
      effectsText = op.success
        ? 'Operation concluded without direct resource impact.'
        : 'Operation failed. Agents successfully extracted with no further losses.';
    }

    if (op.specialResult?.type === 'recruit') {
      const p = op.specialResult.person;
      effectsText += `\n\nNEW RECRUIT: ${p.name}  [${p.role.toUpperCase()}]  Skill ${p.skillLevel}`;
    }

    this._opResEffects.setText(effectsText);
    this._opResultModal.setVisible(true);
  }

  // ─── Time advance + post-processing ──────────────────────────────────────────

  _onAdvanceBy(years) {
    const state = getGameState();

    // Block all time advance after game over
    if (state.flags?.gameOver) {
      this._appendNotice('The battle is over. Use Review Mode or start a New Game.');
      return;
    }

    if (state.events.pendingResponse) {
      this._appendNotice('Resolve the current event before advancing time.');
      return;
    }

    const result = advanceTime(years);
    if (!result) return;  // blocked by pending event (safety check)

    this._afterTimeAdvance(result);
    this._refreshHUD();
  }

  _afterTimeAdvance(result) {
    if (!result) return;

    // ── Narrative audio stinger: year 2081 / 350 years remaining ─────────────
    {
      const st = getGameState();
      if (!st.flags.audioTrack1Played && st.timeline.yearsRemaining <= 350) {
        st.flags.audioTrack1Played = true;
        playAudioFile('/audio/signal-2081.m4a');
      }
    }

    // Log retirement / recruits / research / construction / operations notices
    for (const p of result.retiredPersonnel) {
      this._appendNotice(`  ${p.name} has retired (age ${p.age}).`);
    }
    for (const p of (result.newRecruits || [])) {
      this._appendNotice(`  NEW RECRUIT: ${p.name} [${p.role}] Sk${p.skillLevel} joined HORIZON.`);
    }
    if (result.completedResearch) {
      this._appendNotice(`  RESEARCH COMPLETE: ${result.completedResearch.name}`);
      const st2 = getGameState();
      st2.activityLog.push({ year: st2.timeline.currentYear, type: 'research', text: `Research complete: ${result.completedResearch.name}` });
    }
    if (result.completedConstruction) {
      const cc = result.completedConstruction;
      if (cc.type === 'build' && cc.facility) {
        this._appendNotice(`  CONSTRUCTION COMPLETE: ${cc.facility.name} is now operational.`);
        const st3 = getGameState();
        st3.activityLog.push({ year: st3.timeline.currentYear, type: 'construction', text: `${cc.facility.name} constructed` });
      } else if (cc.type === 'upgrade' && cc.facility) {
        this._appendNotice(`  UPGRADE COMPLETE: ${cc.facility.name} is now Level ${cc.facility.level}.`);
        const st3 = getGameState();
        st3.activityLog.push({ year: st3.timeline.currentYear, type: 'construction', text: `${cc.facility.name} upgraded to Level ${cc.facility.level}` });
      }
      recalculateRates(getGameState());
      this._refreshGrid();
    }
    if (result.completedOperation) {
      const op = result.completedOperation;
      this._appendNotice(op.success ? `  OPERATION COMPLETE: ${op.label}` : `  OPERATION FAILED: ${op.label}`);
      this._showOperationResult(op);
      this._sampledOpIds = null;
    }

    // Always refresh the project strip after any time advance
    this._refreshProjectStrip();

    // Refresh whichever panel is open so new state is immediately visible
    if (this._activeTab === 'personnel') {
      this._showPersonnelPanel();
    } else if (this._activeTab === 'research') {
      this._showResearchPanel();
    } else if (this._activeTab === 'base') {
      this._refreshInfoPanel();
    }

    if (result.invasionReached) {
      this._startFinalBattle();
      return;   // final battle modal takes over — skip all further processing
    }

    // ── Era change → launch Council Session ──────────────────────────────────
    // This takes priority over firing events for the current advance.
    if (result.eraChanged) {
      const state = getGameState();
      this._appendNotice(`>> ERA ${result.newEra}: ${result.eraName} HAS BEGUN — COUNCIL VOTE CALLED`);
      buildSessionDelegates(result.newEra, state);
      playSFX('era');
      stopAmbient(1.8);  // fade out command drone before scene switch
      // Brief delay so _refreshHUD() (called synchronously after this method)
      // completes before the scene transitions.
      this.time.delayedCall(100, () => {
        this.scene.start('CouncilSession', { era: result.newEra, eraName: result.eraName });
      });
      return;  // skip event modal — CouncilSession owns the transition
    }

    if (result.firedEvents && result.firedEvents.length > 0) {
      playSFX('event');
      this._showEventModal(result.firedEvents[0]);
    }
  }

  // ─── Event modal ──────────────────────────────────────────────────────────────

  _buildEventModal() {
    const W = 1280, H = 720;
    this._eventModal = this.add.container(0, 0).setVisible(false).setDepth(10);

    // Dim overlay
    const dim = this.add.rectangle(W / 2, H / 2, W, H, 0x000000, 0.75);
    this._eventModal.add(dim);

    // Panel
    const panelX = 120, panelY = 80, panelW = W - 240, panelH = H - 160;
    const panel = this.add.rectangle(
      panelX + panelW / 2,
      panelY + panelH / 2,
      panelW, panelH,
      CLR.panel
    ).setStrokeStyle(2, CLR.selectBdr);
    this._eventModal.add(panel);

    // ── Static header texts (always visible) ──────────────────────────────────
    this._evtEraLabel = this.add.text(panelX + 20, panelY + 16, '', {
      ...FONT, fontSize: '11px', color: CLR.grey
    });
    this._evtTitle = this.add.text(panelX + 20, panelY + 34, '', {
      ...FONT, fontSize: '20px', color: CLR.amber
    });
    this._evtDesc = this.add.text(panelX + 20, panelY + 68, '', {
      ...FONT, fontSize: '13px', color: CLR.white,
      wordWrap: { width: panelW - 40 }, lineSpacing: 4
    });
    this._eventModal.add([this._evtEraLabel, this._evtTitle, this._evtDesc]);

    // ── Choice buttons (up to 3 — hidden during result phase) ─────────────────
    this._evtChoiceBtns = [];
    for (let i = 0; i < 3; i++) {
      const btn = this.add.text(panelX + 20, panelY + 178 + i * 120, '', {
        ...FONT, fontSize: '12px', color: CLR.amber,
        backgroundColor: '#1a2e3e',
        padding: { x: 14, y: 10 },
        wordWrap: { width: panelW - 50 },
        lineSpacing: 5
      }).setInteractive();
      btn.on('pointerover', () => btn.setColor('#ffffff'));
      btn.on('pointerout',  () => btn.setColor(CLR.amber));
      this._eventModal.add(btn);
      this._evtChoiceBtns.push(btn);
    }

    // ── Result phase (hidden until a choice is made) ───────────────────────────
    const ry = panelY + 168;  // result content starts here

    this._evtResChoiceLabel = this.add.text(panelX + 20, ry, '', {
      ...FONT, fontSize: '11px', color: CLR.lightGrey
    });
    this._evtResRollLine = this.add.text(panelX + 20, ry + 28, '', {
      ...FONT, fontSize: '13px', color: CLR.white, fontStyle: 'bold'
    });
    this._evtResStatusLine = this.add.text(panelX + 20, ry + 58, '', {
      ...FONT, fontSize: '22px', fontStyle: 'bold'
    });
    this._evtResEffectsLine = this.add.text(panelX + 20, ry + 100, '', {
      ...FONT, fontSize: '12px', color: CLR.lightGrey,
      wordWrap: { width: panelW - 40 }
    });
    this._evtResDestroyLine = this.add.text(panelX + 20, ry + 148, '', {
      ...FONT, fontSize: '14px', color: CLR.red, fontStyle: 'bold'
    });
    this._evtContinueBtn = this.add.text(panelX + 20, ry + 200, '[ CONTINUE ]', {
      ...FONT, fontSize: '14px', color: CLR.amber,
      backgroundColor: '#1a2e3e', padding: { x: 14, y: 10 }
    }).setInteractive();
    this._evtContinueBtn.on('pointerover', () => this._evtContinueBtn.setColor('#ffffff'));
    this._evtContinueBtn.on('pointerout',  () => this._evtContinueBtn.setColor(CLR.amber));

    this._evtResultPhaseObjs = [
      this._evtResChoiceLabel, this._evtResRollLine, this._evtResStatusLine,
      this._evtResEffectsLine, this._evtResDestroyLine, this._evtContinueBtn
    ];
    this._eventModal.add(this._evtResultPhaseObjs);
    for (const obj of this._evtResultPhaseObjs) obj.setVisible(false);
  }

  _showEventModal(event) {
    const state = getGameState();
    const era   = ERAS.find(e => e.era === event.era) || ERAS[0];

    this._evtEraLabel.setText(`ERA ${event.era}: ${era.name}  —  YEAR ${state.timeline.currentYear}`);
    this._evtTitle.setText(event.name.toUpperCase());
    this._evtDesc.setText(event.description);

    // Ensure result phase is hidden; show choice buttons
    for (const obj of this._evtResultPhaseObjs) obj.setVisible(false);

    const RISK_COLORS = { low: '#52e07a', medium: CLR.amber, high: '#e07070' };
    const RISK_BADGES = { low: '✓ LOW RISK', medium: '◆ MED RISK', high: '⚠ HIGH RISK' };

    const fmtEfx = effects =>
      effects
        ? Object.entries(effects)
            .filter(([k]) => !k.startsWith('_'))
            .map(([k, v]) => `${v >= 0 ? '+' : ''}${v} ${RATE_LABELS[k] || k}`)
            .join('  ') || '—'
        : '—';

    for (let i = 0; i < 3; i++) {
      const btn    = this._evtChoiceBtns[i];
      const choice = event.choices[i];

      btn.setVisible(!!choice);
      if (!choice) continue;

      const riskLevel = choice.riskLevel || 'medium';
      const riskColor = RISK_COLORS[riskLevel] || CLR.amber;
      const riskBadge = RISK_BADGES[riskLevel] || '';
      btn.setColor(riskColor);
      btn.removeAllListeners('pointerout');
      btn.on('pointerout', () => btn.setColor(riskColor));

      // Probability line
      const hasProb  = choice.probability !== undefined && choice.probability < 1.0;
      const probStr  = hasProb ? `${Math.round(choice.probability * 100)}% success` : 'GUARANTEED';

      // Effects lines
      const successLine = `✓ ${fmtEfx(choice.effects)}${choice.rateEffects ? '  ' + Object.entries(choice.rateEffects).map(([k,v]) => `${v>=0?'+':''}${v} ${RATE_LABELS[k]||k}/yr`).join('  ') : ''}`;
      const failLine    = hasProb ? `  ✗ Fail: ${fmtEfx(choice.failEffects)}` : '';

      // Facility destruction warning
      const destroyWarning =
        (choice.facilityDestruction         ? '  ⚠ DESTROYS FACILITY' : '') +
        (choice.facilityDestructionOnFail   ? '  ⚠ FAILURE MAY DESTROY FACILITY' : '');

      btn.setText(
        `[${i + 1}]  ${choice.label}  —  ${riskBadge}  ·  ${probStr}\n` +
        `     ${choice.description}\n` +
        `     ${successLine}${failLine}${destroyWarning}`
      );

      btn.removeAllListeners('pointerdown');
      btn.on('pointerdown', () => this._onEventChoice(event, choice.id));
    }

    this._eventModal.setVisible(true);
  }

  /** Player selects a choice — run the probability roll, then show the result phase. */
  _onEventChoice(event, choiceId) {
    const state    = getGameState();
    const rollData = resolveEventChoice(event, choiceId, state);
    // Effects are already applied; now show the result before fully closing the modal
    this._showEventResult(rollData);
  }

  /** Display the roll result inside the event modal (result phase). */
  _showEventResult(rollData) {
    const { rolled, roll, required, success, appliedEffects, destroyedFacility, choice } = rollData;

    // Hide choice buttons, show result phase
    for (const btn of this._evtChoiceBtns) btn.setVisible(false);
    for (const obj of this._evtResultPhaseObjs) obj.setVisible(true);

    // Choice label
    this._evtResChoiceLabel.setText(`Selected: ${choice?.label || '—'}`);

    // Roll line
    if (rolled) {
      this._evtResRollLine.setText(
        `Roll: ${roll.toFixed(4)}   |   Required: < ${required.toFixed(4)}`
      );
    } else {
      this._evtResRollLine.setText('Guaranteed outcome — no probability roll.');
    }

    // Success / Failure status
    if (success) {
      this._evtResStatusLine.setText('✓  SUCCESS').setColor('#52e07a');
    } else {
      this._evtResStatusLine.setText('✗  FAILURE').setColor('#e07070');
    }

    // Applied effects summary
    const efxEntries = Object.entries(appliedEffects || {}).filter(([k]) => !k.startsWith('_'));
    const efxStr = efxEntries.length > 0
      ? efxEntries.map(([k, v]) => `${v >= 0 ? '+' : ''}${v} ${RATE_LABELS[k] || k}`).join('   ')
      : 'No resource changes.';
    this._evtResEffectsLine.setText(`Outcome: ${efxStr}`);

    // Facility destruction
    if (destroyedFacility) {
      this._evtResDestroyLine.setText(`⚠ FACILITY DESTROYED: ${destroyedFacility.name}`).setVisible(true);
    } else {
      this._evtResDestroyLine.setVisible(false);
    }

    // Wire CONTINUE to close
    this._evtContinueBtn.removeAllListeners('pointerdown');
    this._evtContinueBtn.on('pointerdown', () => this._closeEventModal(!!destroyedFacility));
  }

  /** Close the event modal and refresh all relevant UI. */
  _closeEventModal(facilityDestroyed = false) {
    this._eventModal.setVisible(false);
    for (const obj of this._evtResultPhaseObjs) obj.setVisible(false);

    const state = getGameState();
    const last  = state.events.history.slice(-1)[0];
    if (last) this._appendNotice(`  EVENT: "${last.chosenLabel}" — ${last.success ? 'SUCCESS' : 'FAILURE'}`);

    // If a facility was destroyed, recalculate rates and refresh the grid
    if (facilityDestroyed) {
      recalculateRates(state);
      this._refreshGrid();
    }

    this._refreshHUD();

    // Event resolves change state significantly — always scroll back to top of panel
    this._resetInfoScroll();

    if (this._selectedCol !== null) {
      const facility = getGridCell(this._selectedCol, this._selectedRow, state);
      if (!facility) {
        // Selected facility was destroyed — deselect and show overview
        this._clearSelection();
        this._showOverview();
      } else {
        this._showFacilityDetail(facility);
      }
    } else {
      this._showOverview();
    }
  }

  // ─── Bottom bar ───────────────────────────────────────────────────────────────

  _buildBottomBar() {
    const rowA = BOTTOM_Y + 14;   // project strip row
    const rowB = BOTTOM_Y + 56;   // buttons + notices row

    // ── Row A: Active Projects strip ──────────────────────────────────────────
    this.add.text(16, rowA, 'ACTIVE PROJECTS', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });

    // Three track labels (static)
    const tracks = ['RESEARCH', 'CONSTRUCTION', 'OPERATIONS'];
    const trackX = [16, 430, 810];
    tracks.forEach((label, i) => {
      this.add.text(trackX[i], rowA + 14, label, {
        ...FONT, fontSize: '10px', color: CLR.grey
      });
    });

    // Dynamic status text for each track
    this._projectStrip = {
      research:     this.add.text(trackX[0] + 76, rowA + 14, '—', { ...FONT, fontSize: '11px', color: CLR.lightGrey }),
      construction: this.add.text(trackX[1] + 96, rowA + 14, '—', { ...FONT, fontSize: '11px', color: CLR.lightGrey }),
      operations:   this.add.text(trackX[2] + 80, rowA + 14, '—', { ...FONT, fontSize: '11px', color: CLR.lightGrey })
    };

    // ── Row B: Save | Debug | Advance buttons | Notices ───────────────────────
    this._makeBtn(16, rowB, '[ SAVE ]', () => {
      const ok = saveGame(getGameState());
      this._appendNotice(ok ? 'Game saved.' : 'Save failed!');
    });

    // Advance time buttons: +1yr / +5yr / +10yr / +20yr
    const advBtns = [
      { label: '+1 YR',  years: 1  },
      { label: '+5 YRS', years: 5  },
      { label: '+10 YRS',years: 10 },
      { label: '+20 YRS',years: 20 }
    ];
    let bx = 220;
    for (const ab of advBtns) {
      this._makeBtn(bx, rowB, `[ ${ab.label} ]`, () => this._onAdvanceBy(ab.years));
      bx += 100;
    }

    // Notice strip (right side)
    this._noticeText = this.add.text(640, rowB, '', {
      ...FONT, fontSize: '11px', color: CLR.teal,
      wordWrap: { width: 620 }
    });

    // Initial project strip render
    this._refreshProjectStrip();
  }

  /** Update the project status text in the bottom bar. */
  _refreshProjectStrip() {
    const state = getGameState();

    // Research track
    const ip = state.research.inProgress;
    if (ip) {
      const ipDef = getNodeDef(ip.nodeId);
      const name  = ipDef ? ipDef.name : ip.nodeId;
      this._projectStrip.research.setText(`${name} (ETA ${ip.completesAtYear})`);
      this._projectStrip.research.setColor(CLR.teal);
    } else {
      this._projectStrip.research.setText('— empty —');
      this._projectStrip.research.setColor(CLR.grey);
    }

    // Construction track
    const cp = getConstructionProject(state);
    if (cp) {
      this._projectStrip.construction.setText(`${cp.label} (ETA ${cp.completesAtYear})`);
      this._projectStrip.construction.setColor(CLR.amber);
    } else {
      this._projectStrip.construction.setText('— empty —');
      this._projectStrip.construction.setColor(CLR.grey);
    }

    // Operations track
    const hasFieldOps = state.facilities.built.some(f => f.type === 'field_ops_center');
    const activeOp    = state.projects?.operations;
    if (!hasFieldOps) {
      this._projectStrip.operations.setText('Requires Field Operations Center');
      this._projectStrip.operations.setColor(CLR.grey);
    } else if (activeOp) {
      this._projectStrip.operations.setText(`${activeOp.label} (ETA ${activeOp.completesAtYear})`);
      this._projectStrip.operations.setColor(CLR.teal);
    } else {
      this._projectStrip.operations.setText('— empty — (select Field Ops Center to launch)');
      this._projectStrip.operations.setColor(CLR.grey);
    }
  }

  _makeBtn(x, y, label, onClick) {
    const btn = this.add.text(x, y, label, {
      ...FONT, fontSize: '14px', color: CLR.amber,
      backgroundColor: '#1a2e3e',
      padding: { x: 12, y: 8 }
    }).setInteractive();
    btn.on('pointerover', () => btn.setColor('#ffffff'));
    btn.on('pointerout',  () => btn.setColor(CLR.amber));
    btn.on('pointerdown', onClick);
    return btn;
  }

  // ─── Notice log ───────────────────────────────────────────────────────────────

  /** Append a one-liner to the bottom notice strip (keeps last 3 lines visible). */
  _appendNotice(msg) {
    const current = this._noticeText ? this._noticeText.text : '';
    const lines   = current ? current.split('\n') : [];
    lines.push(msg);
    if (lines.length > 3) lines.splice(0, lines.length - 3);
    if (this._noticeText) this._noticeText.setText(lines.join('\n'));
  }

  // ─── Phase 5: Year Zero Climax ────────────────────────────────────────────────

  /**
   * Build the persistent final-battle modal container (depth 12).
   * The static frame (dim, panel, title bar) is built once; dynamic content
   * is added/removed via _fbText / _fbButton helpers tracked in _fbModalObjs.
   */
  _buildFinalBattleModal() {
    const cx = 640, cy = 350;
    const pw = 720, ph = 520;
    const px = cx - pw / 2;
    const py = cy - ph / 2;

    // Store panel geometry for sub-renderers
    this._fbPx = px; this._fbPy = py;
    this._fbPw = pw; this._fbPh = ph;

    // Dim overlay
    const dim = this.add.rectangle(640, 360, 1280, 720, 0x000000, 0.85).setDepth(12);

    // Panel background
    const panel = this.add.rectangle(cx, cy, pw, ph, 0x0d1117)
      .setStrokeStyle(2, 0xf7a020).setDepth(12);

    // Title bar strip
    const titleBar = this.add.rectangle(cx, py + 20, pw, 40, 0x1a1a2e).setDepth(12);

    // Static title text
    const titleTxt = this.add.text(cx, py + 20, 'YEAR ZERO — THE FINAL STAND', {
      fontFamily: 'monospace', fontSize: '15px', color: '#f7a020', fontStyle: 'bold'
    }).setOrigin(0.5).setDepth(12);

    this._fbModal = this.add.container(0, 0, [dim, panel, titleBar, titleTxt]);
    this._fbModal.setDepth(12).setVisible(false);
    this._fbModalObjs = [];
  }

  /** Destroy all dynamic content objects and reset the list. */
  _fbClearContent() {
    for (const obj of this._fbModalObjs) {
      if (obj && obj.destroy) obj.destroy();
    }
    this._fbModalObjs = [];
  }

  /** Create tracked text at depth 13. */
  _fbText(x, y, str, style = {}) {
    const t = this.add.text(x, y, str, {
      fontFamily: 'monospace', fontSize: '12px', color: '#c0c0c0',
      wordWrap: { width: this._fbPw - 40 },
      ...style
    }).setDepth(13);
    this._fbModalObjs.push(t);
    return t;
  }

  /** Create a tracked interactive button at depth 13. */
  _fbButton(x, y, label, active, callback) {
    const color = active ? '#f7a020' : '#555555';
    const btn = this.add.text(x, y, label, {
      fontFamily: 'monospace', fontSize: '13px', color,
      backgroundColor: active ? '#1a1a2e' : null,
      padding: { x: 10, y: 5 }
    }).setDepth(13);
    if (active) {
      btn.setInteractive({ useHandCursor: true });
      btn.on('pointerover', () => btn.setColor('#ffffff'));
      btn.on('pointerout',  () => btn.setColor('#f7a020'));
      btn.on('pointerdown', callback);
    }
    this._fbModalObjs.push(btn);
    return btn;
  }

  // ── Probability & scoring helpers ────────────────────────────────────────────

  /**
   * Compute the clamped success chance for a choice given current state.
   * Returns 1.0 for guaranteed choices (baseChance >= 1.0).
   */
  _computeChance(choice, state) {
    if (choice.baseChance >= 1.0) return 1.0;

    // Find the crisis this choice belongs to (for resourceKey)
    const crisis = FINAL_BATTLE_DATA.find(c => c.choices.some(ch => ch.id === choice.id));
    const resKey = crisis ? crisis.resourceKey : 'readiness';
    const resMax = state.resources[resKey]?.max || 1000;
    const resCur = state.resources[resKey]?.current || 0;

    let chance = choice.baseChance + (resCur / resMax) * choice.resourceScale;

    // Research penalty: −0.30 if a required node is not completed
    if (choice.requiresResearch && !state.research.completed.includes(choice.requiresResearch)) {
      chance -= 0.30;
    }

    return Math.min(0.95, Math.max(0.05, chance));
  }

  /**
   * Score 0–100 from the final resource snapshot.
   * Readiness 35 | Morale 20 | Intel 15 | Funding 10 | Research 15 | Facilities 5
   */
  _computeBaseScore(state) {
    const r = state.resources;
    let score = 0;
    score += (r.readiness.current    / (r.readiness.max    || 1000)) * 35;
    score += (r.publicMorale.current / (r.publicMorale.max || 100))  * 20;
    score += (Math.min(r.intel.current,   500) / 500)   * 15;
    score += (Math.min(r.funding.current, 2000) / 2000) * 10;
    score += (Math.min(state.research.completed.length, 12) / 12) * 15;
    const built = state.facilities.built;
    if (built.length > 0) {
      const avgCond = built.reduce((s, f) => s + (f.condition ?? 100), 0) / built.length;
      score += (avgCond / 100) * 5;
    }
    return Math.round(score);
  }

  /** Map a total score (0–245) to a named outcome tier. */
  _getOutcomeTier(totalScore) {
    if (totalScore >= 180) return {
      tier: 1, label: 'PERFECT DEFENSE', color: '#52e07a',
      summary: 'The Veil invasion is repelled with minimal losses. HORIZON\'s legacy will endure for millennia.'
    };
    if (totalScore >= 130) return {
      tier: 2, label: 'DECISIVE VICTORY', color: '#a0e052',
      summary: 'Humanity survives. The cost was enormous, but the Veil fleet is broken and retreating.'
    };
    if (totalScore >= 80) return {
      tier: 3, label: 'PYRRHIC VICTORY', color: '#f7a020',
      summary: 'The invasion is stopped — barely. Civilisation will need generations to recover.'
    };
    if (totalScore >= 40) return {
      tier: 4, label: 'DEFEAT', color: '#e07070',
      summary: 'The Veil establish a foothold. HORIZON\'s systems fail under the weight of the assault. Humanity retreats to the shadows.'
    };
    return {
      tier: 5, label: 'CATASTROPHE', color: '#e03030',
      summary: 'The last defense collapses. The Veil take Earth. Somewhere, perhaps, a few survive to remember what was lost.'
    };
  }

  // ── Battle flow ──────────────────────────────────────────────────────────────

  /** Entry point — called by _afterTimeAdvance when invasionReached is true. */
  _startFinalBattle() {
    this._fbCrisisIdx     = 0;
    this._fbCrisisResults = [];
    this._fbTotalScore    = 0;
    this._fbPhase         = 'intro';
    this._fbModal.setVisible(true);
    this._renderFinalBattlePhase();
  }

  /** Dispatcher — routes to the correct phase renderer. */
  _renderFinalBattlePhase() {
    this._fbClearContent();
    switch (this._fbPhase) {
      case 'intro':   this._renderFBIntro();        break;
      case 'choice':  this._renderFBCrisisChoice(); break;
      case 'result':  this._renderFBCrisisResult(); break;
      case 'outcome': this._renderFBOutcome();      break;
    }
  }

  /** Intro screen: preparation score + [ BEGIN ] button. */
  _renderFBIntro() {
    const state = getGameState();
    const base  = this._computeBaseScore(state);
    const px = this._fbPx, py = this._fbPy, pw = this._fbPw;

    this._fbText(px + 20, py + 58, 'THE VEIL HAS ARRIVED.', {
      fontSize: '20px', color: '#e07070', fontStyle: 'bold'
    });
    this._fbText(px + 20, py + 96,
      `Year ${state.timeline.currentYear}. After ${state.timeline.totalYearsElapsed} years of preparation,\nhumanity faces the enemy it was never sure was coming.`,
      { fontSize: '12px', color: '#c0c0c0' }
    );

    this._fbText(px + 20, py + 160, 'PREPARATION SCORE', {
      fontSize: '10px', color: '#888888'
    });
    this._fbText(px + 20, py + 178, `${base} / 100`, {
      fontSize: '22px', color: '#f7a020', fontStyle: 'bold'
    });

    this._fbText(px + 20, py + 222,
      'Three crises stand between humanity and oblivion.\nYour choices — and your accumulated resources — will decide the outcome.',
      { fontSize: '12px', color: '#a0a0a0' }
    );

    this._fbText(px + 20, py + 290,
      'Each crisis: choose a response · roll for success · earn points toward your final score.',
      { fontSize: '10px', color: '#666666' }
    );

    this._fbText(px + 20, py + 315,
      'Perfect Defense ≥180  ·  Decisive Victory ≥130  ·  Pyrrhic Victory ≥80\nDefeat ≥40  ·  Catastrophe <40          (Max possible: 245 points)',
      { fontSize: '10px', color: '#666666' }
    );

    this._fbButton(
      px + pw / 2 - 100, py + this._fbPh - 60,
      '[ BEGIN THE FINAL STAND ]',
      true,
      () => { this._fbPhase = 'choice'; this._renderFinalBattlePhase(); }
    );
  }

  /** Crisis choice screen: shows current crisis + 3 choices with success %. */
  _renderFBCrisisChoice() {
    const state  = getGameState();
    const crisis = FINAL_BATTLE_DATA[this._fbCrisisIdx];
    const px = this._fbPx, py = this._fbPy, pw = this._fbPw;

    const RES_LABELS = {
      readiness: 'Readiness', publicMorale: 'Morale', intel: 'Intel',
      funding: 'Funding', sp: 'Sci.Prog'
    };

    this._fbText(px + 20, py + 50, crisis.title, {
      fontSize: '10px', color: '#888888'
    });
    this._fbText(px + 20, py + 66, crisis.name, {
      fontSize: '17px', color: '#f7a020', fontStyle: 'bold'
    });
    this._fbText(px + 20, py + 100, crisis.description, {
      fontSize: '11px', color: '#c0c0c0', wordWrap: { width: pw - 40 }
    });

    const resVal = Math.round(state.resources[crisis.resourceKey]?.current || 0);
    this._fbText(px + 20, py + 132,
      `Key resource: ${RES_LABELS[crisis.resourceKey] || crisis.resourceKey} = ${resVal}`,
      { fontSize: '10px', color: '#888888' }
    );

    let y = py + 162;
    crisis.choices.forEach((choice, i) => {
      const chance    = this._computeChance(choice, state);
      const chanceStr = choice.baseChance >= 1.0
        ? 'GUARANTEED'
        : `${Math.round(chance * 100)}% success`;

      const hasResearchPenalty = choice.requiresResearch &&
        !state.research.completed.includes(choice.requiresResearch);

      this._fbText(px + 20, y,
        `[${i + 1}]  ${choice.label}`,
        { fontSize: '12px', color: '#e0e0e0', fontStyle: 'bold' }
      );
      y += 18;

      this._fbText(px + 32, y, choice.description, {
        fontSize: '10px', color: '#909090', wordWrap: { width: pw - 160 }
      });
      y += 15;

      if (hasResearchPenalty) {
        this._fbText(px + 32, y,
          `⚠ Missing: ${choice.requiresResearch} (−30% to success chance)`,
          { fontSize: '10px', color: '#e07070' }
        );
        y += 14;
      }

      this._fbText(px + 32, y, chanceStr, {
        fontSize: '11px',
        color: choice.baseChance >= 1.0 ? '#52e07a'
          : chance >= 0.65 ? '#52e07a'
          : chance >= 0.40 ? '#f7a020'
          : '#e07070'
      });

      this._fbButton(px + pw - 130, y - (hasResearchPenalty ? 47 : 33),
        `[ SELECT ]`, true, () => this._onFBChoiceSelected(i)
      );

      y += 28;
    });
  }

  /** Process choice selection: roll dice, apply effects, record result. */
  _onFBChoiceSelected(choiceIndex) {
    const state  = getGameState();
    const crisis = FINAL_BATTLE_DATA[this._fbCrisisIdx];
    const choice = crisis.choices[choiceIndex];
    const chance = this._computeChance(choice, state);

    let success, roll;
    if (choice.baseChance >= 1.0) {
      success = true;
      roll    = -1;   // sentinel: no roll needed
    } else {
      roll    = Math.random();
      success = roll < chance;
    }

    // Apply resource effects
    const effects = success ? choice.successEffects : choice.failEffects;
    if (effects) {
      for (const [key, delta] of Object.entries(effects)) {
        if (state.resources[key] !== undefined) {
          const r = state.resources[key];
          r.current = Math.max(0, Math.min(r.current + delta, r.max ?? Infinity));
          r.current = Math.round(r.current * 10) / 10;
        }
      }
    }

    const score = success ? choice.successScore : Math.floor(choice.successScore * 0.25);
    this._fbTotalScore += score;
    this._fbCrisisResults.push({
      crisisId: crisis.id,
      choiceId: choice.id,
      success,
      score,
      roll,
      required: chance
    });

    this._fbPhase = 'result';
    this._renderFinalBattlePhase();
  }

  /** Result screen: shows roll outcome, score delta, and continue button. */
  _renderFBCrisisResult() {
    const res    = this._fbCrisisResults[this._fbCrisisResults.length - 1];
    const crisis = FINAL_BATTLE_DATA[this._fbCrisisIdx];
    const choice = crisis.choices.find(c => c.id === res.choiceId);
    const px = this._fbPx, py = this._fbPy, pw = this._fbPw;

    const statusColor = res.success ? '#52e07a' : '#e07070';
    const statusLabel = res.success ? '✓  SUCCESS' : '✗  FAILURE';

    this._fbText(px + 20, py + 55, crisis.title, {
      fontSize: '10px', color: '#888888'
    });
    this._fbText(px + 20, py + 70, crisis.name, {
      fontSize: '14px', color: '#f7a020', fontStyle: 'bold'
    });
    this._fbText(px + 20, py + 100, `Selected: ${choice.label}`, {
      fontSize: '11px', color: '#a0a0a0'
    });

    if (res.roll >= 0) {
      this._fbText(px + 20, py + 128,
        `Roll: ${res.roll.toFixed(4)}   |   Required: < ${res.required.toFixed(4)}`,
        { fontSize: '12px', color: '#c0c0c0' }
      );
      this._fbText(px + 20, py + 150, statusLabel, {
        fontSize: '18px', color: statusColor, fontStyle: 'bold'
      });
    } else {
      this._fbText(px + 20, py + 128, 'Guaranteed success — no roll needed.', {
        fontSize: '12px', color: '#52e07a'
      });
      this._fbText(px + 20, py + 150, '✓  SUCCESS', {
        fontSize: '18px', color: '#52e07a', fontStyle: 'bold'
      });
    }

    this._fbText(px + 20, py + 186,
      `Crisis score: +${res.score} pts   (running total: ${this._fbTotalScore} / ${
        FINAL_BATTLE_DATA.slice(0, this._fbCrisisIdx + 1).reduce((s, c) => s + c.maxScore, 0)
      })`,
      { fontSize: '13px', color: '#f7a020' }
    );

    // Resource delta summary
    const RES_LABELS = {
      readiness: 'Readiness', publicMorale: 'Morale', intel: 'Intel', funding: 'Funding', sp: 'SP'
    };
    const effects = res.success ? choice.successEffects : choice.failEffects;
    if (effects && Object.keys(effects).length > 0) {
      const deltaStr = Object.entries(effects)
        .map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${RES_LABELS[k] || k}`)
        .join('   ');
      this._fbText(px + 20, py + 214, `Resource changes: ${deltaStr}`, {
        fontSize: '11px', color: '#909090'
      });
    } else {
      this._fbText(px + 20, py + 214, 'No resource changes.', {
        fontSize: '11px', color: '#666666'
      });
    }

    const isLast    = this._fbCrisisIdx >= FINAL_BATTLE_DATA.length - 1;
    const nextLabel = isLast
      ? '[ SEE FINAL OUTCOME ]'
      : `[ CRISIS ${this._fbCrisisIdx + 2} OF ${FINAL_BATTLE_DATA.length} → ]`;

    this._fbButton(
      px + pw / 2 - 90, py + this._fbPh - 60,
      nextLabel, true,
      () => {
        if (isLast) {
          this._fbPhase = 'outcome';
        } else {
          this._fbCrisisIdx++;
          this._fbPhase = 'choice';
        }
        this._renderFinalBattlePhase();
      }
    );
  }

  /** Outcome screen: final score, tier, narrative, New Game + Review Mode buttons. */
  _renderFBOutcome() {
    const state     = getGameState();
    const baseScore = this._computeBaseScore(state);
    const total     = baseScore + this._fbTotalScore;
    const tier      = this._getOutcomeTier(total);
    const px = this._fbPx, py = this._fbPy, pw = this._fbPw;

    // Persist to state and auto-save
    state.flags.gameOver    = true;
    state.flags.outcomeTier = tier.tier;
    state.flags.finalScore  = total;
    saveGame(state);

    // Play win/loss audio stinger (once per game-over event)
    if (!state.flags.audioEndingPlayed) {
      state.flags.audioEndingPlayed = true;
      if (tier.tier <= 3) {
        playAudioFile('/audio/thank-you-win.m4a');
      } else {
        playAudioFile('/audio/thank-you-loss.m4a');
      }
    }

    this._fbText(px + 20, py + 50, 'FINAL OUTCOME', {
      fontSize: '10px', color: '#888888'
    });
    this._fbText(px + 20, py + 66, tier.label, {
      fontSize: '24px', color: tier.color, fontStyle: 'bold'
    });
    this._fbText(px + 20, py + 106, tier.summary, {
      fontSize: '12px', color: '#c0c0c0', wordWrap: { width: pw - 40 }
    });

    this._fbText(px + 20, py + 158, 'SCORE BREAKDOWN', {
      fontSize: '10px', color: '#666666'
    });
    this._fbText(px + 20, py + 174,
      `Preparation (resources · research · facilities):   ${baseScore} / 100`,
      { fontSize: '11px', color: '#a0a0a0' }
    );
    this._fbText(px + 20, py + 192,
      `Crisis performance:                                ${this._fbTotalScore} / 145`,
      { fontSize: '11px', color: '#a0a0a0' }
    );
    this._fbText(px + 20, py + 214,
      `TOTAL SCORE:  ${total} / 245`,
      { fontSize: '15px', color: tier.color, fontStyle: 'bold' }
    );

    // Per-crisis breakdown
    let y = py + 250;
    for (const r of this._fbCrisisResults) {
      const c    = FINAL_BATTLE_DATA.find(cr => cr.id === r.crisisId);
      const icon = r.success ? '✓' : '✗';
      const clr  = r.success ? '#52e07a' : '#e07070';
      this._fbText(px + 20, y,
        `${icon}  ${c.name}  +${r.score} pts`,
        { fontSize: '11px', color: clr }
      );
      y += 18;
    }

    // Buttons — New Game and Review Mode side by side
    this._fbButton(
      px + 20, py + this._fbPh - 58,
      '[ NEW GAME ]',
      true,
      () => {
        this._fbClearContent();
        this._fbModal.setVisible(false);
        // Overwrite save with fresh state, then restart the scene
        initGameState(null);
        saveGame(getGameState());
        this.scene.restart();
      }
    );

    this._fbButton(
      px + 160, py + this._fbPh - 58,
      '[ REVIEW MODE — EXAMINE FINAL STATE ]',
      true,
      () => {
        this._fbClearContent();
        this._fbModal.setVisible(false);
        this._activateReviewMode();
      }
    );
  }

  /**
   * Activate read-only review mode after the game is over.
   * Shows a persistent banner and updates the overview panel.
   */
  _activateReviewMode() {
    this._isReviewMode = true;

    // Persistent banner just below the HUD
    if (!this._reviewBanner) {
      this._reviewBanner = this.add.text(640, 56, '', {
        fontFamily: 'monospace', fontSize: '11px', color: '#f7a020',
        backgroundColor: '#1a1a2e', padding: { x: 10, y: 3 }
      }).setOrigin(0.5).setDepth(5);
    }

    const state = getGameState();
    const tier  = this._getOutcomeTier(state.flags.finalScore || 0);
    this._reviewBanner.setText(
      `[ REVIEW MODE — ${tier.label} — Score: ${state.flags.finalScore || 0}/245 — Game Over ]`
    );

    // NEW GAME button — persistent in review mode (created once)
    if (!this._newGameReviewBtn) {
      this._newGameReviewBtn = this.add.text(1266, 56, '[ NEW GAME ]', {
        fontFamily: 'monospace', fontSize: '11px', color: '#f7c948',
        backgroundColor: '#1a2233', padding: { x: 10, y: 3 }
      }).setOrigin(1.0, 0.5).setDepth(5).setInteractive();
      this._newGameReviewBtn.on('pointerover', () => this._newGameReviewBtn.setColor('#ffffff'));
      this._newGameReviewBtn.on('pointerout',  () => this._newGameReviewBtn.setColor('#f7c948'));
      this._newGameReviewBtn.on('pointerdown', () => {
        stopAmbient(0.3);
        initGameState(null);
        saveGame(getGameState());
        this.scene.restart();
      });
    }

    // Refresh the info panel so the game-over banner in overview appears
    this._refreshHUD();
    this._setActiveTab('base');
  }
}
