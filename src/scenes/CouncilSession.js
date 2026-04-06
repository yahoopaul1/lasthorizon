/**
 * CouncilSession.js
 * Phase 6: Council Simulation — full-screen Phaser 3 scene.
 *
 * Triggered when an era boundary is crossed (CommandView._afterTimeAdvance).
 * Presents 8 nation delegates, 3 action points, and a vote resolution.
 *
 * Layout (1280 × 720):
 *   ┌──────────────────────────────────────────────────────────────────────┐
 *   │  HEADER — era title, AP counter                                  60px │
 *   ├────────────────────────────────────────────┬─────────────────────────┤
 *   │  DELEGATE GRID  (4 × 2 cards)              │  ACTION PANEL           │
 *   │  cards: ~211 × 289 px each                 │  LOBBY / BRIEF / FAVOUR │
 *   │                                            │  PROCEED TO VOTE        │
 *   ├────────────────────────────────────────────┴─────────────────────────┤
 *   │  ACTION LOG footer                                               68px │
 *   └──────────────────────────────────────────────────────────────────────┘
 */

import Phaser from 'phaser';
import { getGameState }   from '../systems/gamestate.js';
import { saveGame }       from '../saves/storage.js';
import {
  computeVoteTier,
  applyVoteResult,
  recordSession,
  VOTE_TIERS,
  ACTION_COSTS
} from '../systems/council.js';
import { startAmbient, stopAmbient, playSFX } from '../systems/audio.js';

// ─── Layout constants ──────────────────────────────────────────────────────────
const W = 1280, H = 720;
const HEADER_H    = 58;
const FOOTER_H    = 68;
const CARD_AREA_Y = HEADER_H + 6;
const CARD_AREA_B = H - FOOTER_H - 4;   // y of bottom of card area
const CARD_AREA_H = CARD_AREA_B - CARD_AREA_Y;  // ≈584px

const ACTION_X  = 878;
const ACTION_W  = W - ACTION_X - 8;   // ≈394px

const GRID_LEFT = 8;
const GRID_W    = ACTION_X - GRID_LEFT - 8;  // ≈862px
const CARD_COLS = 4, CARD_ROWS = 2, CARD_GAP = 6;
const CARD_W    = Math.floor((GRID_W - CARD_GAP * (CARD_COLS - 1)) / CARD_COLS);   // ≈211px
const CARD_H    = Math.floor((CARD_AREA_H - CARD_GAP) / CARD_ROWS);                // ≈289px

// Bar inside each card
const BAR_SEG_W  = 24;
const BAR_SEG_H  = 11;
const BAR_SEG_GAP = 2;
const BAR_TOTAL_W = BAR_SEG_W * 7 + BAR_SEG_GAP * 6;  // 180px

// Colours (match CommandView palette)
const CLR = {
  bg:       0x0d1b2a,
  panel:    0x0f2233,
  border:   0x1e3a50,
  amber:   '#f7c948',
  teal:    '#4ecdc4',
  white:   '#e8e8e8',
  grey:    '#5a7a96',
  ltGrey:  '#8aaccc',
  red:     '#e05252',
  green:   '#52e07a',
  disabled:'#3a4a5a',
  selBdr:   0xf7c948,   // selected card border
  hostBdr:  0xe05252,   // hostile card border
  friendBdr:0x4ecdc4,   // friendly card border
  neutralBdr:0x2a4a6a   // neutral card border
};
const FONT = { fontFamily: 'Courier New, monospace' };

const { LOBBY_COST, BRIEF_COST, FAVOUR_STRESS_COST } = ACTION_COSTS;
const MAX_AP = 3;

export class CouncilSession extends Phaser.Scene {
  constructor() {
    super({ key: 'CouncilSession' });
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────────────

  create() {
    const sceneData = this.scene.settings.data || {};
    this._era      = sceneData.era      || 2;
    this._eraName  = sceneData.eraName  || 'Unknown Era';

    const state = getGameState();
    // currentDelegates were built by council.js:buildSessionDelegates() in CommandView
    this._delegates = state.council.currentDelegates;

    this._ap                  = MAX_AP;
    this._selectedDelegateIdx = null;
    this._actionsLog          = [];   // string[], most recent last
    this._actionEnabled       = { lobby: false, brief: false, favour: false };
    this._cardRefs            = [];   // { bgRect, dispGfx, dispText, voteText, concernText, selRect }
    this._voteOverlay         = null; // depth-20 overlay shown after vote

    this._buildBackground();
    this._buildHeader();
    this._buildDelegateGrid();
    this._buildActionPanel();
    this._buildFooter();

    this._refreshAllCards();
    this._refreshActionPanel();

    // Audio
    this.input.on('gameobjectdown', () => playSFX('click'));
    startAmbient('council');
  }

  // ─── Background ──────────────────────────────────────────────────────────────

  _buildBackground() {
    // Canvas fill
    this.add.rectangle(W / 2, H / 2, W, H, CLR.bg);

    // Header bar
    this.add.rectangle(W / 2, HEADER_H / 2, W, HEADER_H, 0x0f2233)
      .setStrokeStyle(1, CLR.border);

    // Card area background
    this.add.rectangle(
      GRID_LEFT + GRID_W / 2,
      CARD_AREA_Y + CARD_AREA_H / 2,
      GRID_W + 4,
      CARD_AREA_H + 4,
      0x091929
    ).setStrokeStyle(1, CLR.border);

    // Action panel background
    this.add.rectangle(
      ACTION_X + ACTION_W / 2,
      CARD_AREA_Y + CARD_AREA_H / 2,
      ACTION_W,
      CARD_AREA_H + 4,
      0x0f2233
    ).setStrokeStyle(1, CLR.border);

    // Footer bar
    this.add.rectangle(W / 2, H - FOOTER_H / 2, W, FOOTER_H, 0x0f2233)
      .setStrokeStyle(1, CLR.border);
  }

  // ─── Header ───────────────────────────────────────────────────────────────────

  _buildHeader() {
    // Brand label
    this.add.text(14, 8, 'HORIZON COMMAND', {
      ...FONT, fontSize: '16px', color: CLR.amber
    });

    // Era sub-label
    this.add.text(14, 30, `COALITION VOTE — ERA ${this._era}: ${this._eraName.toUpperCase()}`, {
      ...FONT, fontSize: '12px', color: CLR.teal
    });

    // AP label on right
    this.add.text(ACTION_X + 4, 10, 'ACTION POINTS', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    this._apText = this.add.text(ACTION_X + 4, 26, '', {
      ...FONT, fontSize: '20px', color: CLR.white
    });
    this._updateAPDisplay();

    // Instruction line
    this.add.text(14, 50, 'Click a delegate card to select them, then choose an action.', {
      ...FONT, fontSize: '9px', color: CLR.grey
    });
  }

  _updateAPDisplay() {
    const pips = '█'.repeat(this._ap) + '░'.repeat(MAX_AP - this._ap);
    this._apText.setText(`${pips}  ${this._ap} / ${MAX_AP}`);
    this._apText.setColor(this._ap > 0 ? CLR.amber : CLR.disabled);
  }

  // ─── Delegate grid ────────────────────────────────────────────────────────────

  _buildDelegateGrid() {
    this._delegates.forEach((delegate, i) => {
      const col  = i % CARD_COLS;
      const row  = Math.floor(i / CARD_COLS);
      const cx   = GRID_LEFT + col * (CARD_W + CARD_GAP);
      const cy   = CARD_AREA_Y + row * (CARD_H + CARD_GAP);
      const refs = this._buildOneCard(delegate, cx, cy, i);
      this._cardRefs.push(refs);
    });
  }

  _buildOneCard(delegate, cx, cy, idx) {
    // Background
    const bgRect = this.add.rectangle(
      cx + CARD_W / 2, cy + CARD_H / 2, CARD_W, CARD_H, CLR.panel
    ).setStrokeStyle(2, CLR.border);

    // Flag
    this.add.text(cx + 8, cy + 8, delegate.flag, {
      fontSize: '20px'
    });

    // Nation name
    this.add.text(cx + 34, cy + 11, delegate.nation.toUpperCase(), {
      ...FONT, fontSize: '11px', color: CLR.amber,
      fixedWidth: CARD_W - 42
    });

    // Disposition bar (Graphics)
    const barX = cx + Math.floor((CARD_W - BAR_TOTAL_W) / 2);
    const barY = cy + 38;
    const dispGfx = this.add.graphics();
    this._drawDispositionBar(dispGfx, barX, barY, delegate.disposition);

    // Disposition numeric label
    const dispStr = delegate.disposition > 0 ? `+${delegate.disposition}` : `${delegate.disposition}`;
    const dispText = this.add.text(cx + CARD_W - 32, cy + 36, dispStr, {
      ...FONT, fontSize: '12px', color: CLR.white
    });

    // Concern header
    this.add.text(cx + 8, cy + 60, 'CONCERN:', {
      ...FONT, fontSize: '9px', color: CLR.grey
    });

    // Concern text
    const concernText = this.add.text(cx + 8, cy + 72, delegate.concern, {
      ...FONT, fontSize: '9px', color: CLR.ltGrey,
      wordWrap: { width: CARD_W - 16 }, lineSpacing: 2
    });

    // Vote indicator
    const voteLabel = delegate.disposition >= 0 ? '[ YES ]' : '[ NO  ]';
    const voteColor = delegate.disposition >= 0 ? CLR.green  : CLR.red;
    const voteText  = this.add.text(cx + 8, cy + CARD_H - 26, voteLabel, {
      ...FONT, fontSize: '14px', color: voteColor
    });

    // Disposition description label
    const dispLabelStr = this._dispositionLabel(delegate.disposition);
    const dispLabelClr = delegate.disposition >= 0 ? CLR.teal : CLR.red;
    const dispLabelText = this.add.text(cx + 60, cy + CARD_H - 23, dispLabelStr, {
      ...FONT, fontSize: '10px', color: dispLabelClr
    });

    // Interactive hit area (transparent rect on top)
    const selRect = this.add.rectangle(
      cx + CARD_W / 2, cy + CARD_H / 2, CARD_W, CARD_H, 0x000000, 0
    ).setInteractive();
    selRect.on('pointerover', () => {
      if (this._selectedDelegateIdx !== idx) {
        bgRect.setStrokeStyle(2, 0x4a6a8a);
      }
    });
    selRect.on('pointerout', () => {
      if (this._selectedDelegateIdx !== idx) {
        this._updateCardBorder(idx);
      }
    });
    selRect.on('pointerdown', () => this._selectDelegate(idx));

    return { bgRect, dispGfx, dispText, voteText, dispLabelText, concernText };
  }

  _dispositionLabel(d) {
    if (d >=  3) return 'CHAMPION';
    if (d >=  2) return 'SUPPORTIVE';
    if (d >=  1) return 'FAVOURABLE';
    if (d ===  0) return 'NEUTRAL';
    if (d >= -1) return 'SCEPTICAL';
    if (d >= -2) return 'HOSTILE';
    return 'ADVERSARY';
  }

  _drawDispositionBar(gfx, barX, barY, disposition) {
    gfx.clear();
    for (let i = 0; i < 7; i++) {
      const segPos = i - 3;   // maps to [-3, +3]
      const sx     = barX + i * (BAR_SEG_W + BAR_SEG_GAP);

      let color;
      if (segPos === 0) {
        color = 0x2a4a6a;   // neutral centre — always grey-blue
      } else if (segPos < 0) {
        // Negative segment: lit (red) if disposition <= segPos
        color = disposition <= segPos ? 0xe05252 : 0x0c1e2e;
      } else {
        // Positive segment: lit (teal) if disposition >= segPos
        color = disposition >= segPos ? 0x4ecdc4 : 0x0c1e2e;
      }
      gfx.fillStyle(color);
      gfx.fillRect(sx, barY, BAR_SEG_W, BAR_SEG_H);
    }
  }

  // ─── Action panel ─────────────────────────────────────────────────────────────

  _buildActionPanel() {
    const ax = ACTION_X + 10;
    let   ay = CARD_AREA_Y + 8;

    // ── LOBBY ────────────────────────────────────────────────────────────────────
    this.add.text(ax, ay, '[ LOBBY ]', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    ay += 14;

    this._lobbyBtn = this.add.text(ax, ay, `Spend ${LOBBY_COST} Funding`, {
      ...FONT, fontSize: '12px', color: CLR.amber,
      backgroundColor: '#1a2e3e', padding: { x: 10, y: 6 }
    }).setInteractive();
    this._lobbyBtn.on('pointerdown', () => { if (this._actionEnabled.lobby) this._doLobby(); });
    ay += 34;

    this.add.text(ax, ay, 'Diplomatic pressure. Raises the selected\ndelegate\'s disposition by +1.', {
      ...FONT, fontSize: '9px', color: CLR.grey, lineSpacing: 3
    });
    ay += 36;

    // ── Separator
    this.add.rectangle(ACTION_X + ACTION_W / 2, ay + 2, ACTION_W - 16, 1, CLR.border);
    ay += 10;

    // ── BRIEF ────────────────────────────────────────────────────────────────────
    this.add.text(ax, ay, '[ BRIEF ]', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    ay += 14;

    this._briefBtn = this.add.text(ax, ay, `Spend ${BRIEF_COST} Intel`, {
      ...FONT, fontSize: '12px', color: CLR.amber,
      backgroundColor: '#1a2e3e', padding: { x: 10, y: 6 }
    }).setInteractive();
    this._briefBtn.on('pointerdown', () => { if (this._actionEnabled.brief) this._doBrief(); });
    ay += 34;

    this.add.text(ax, ay, 'Present classified evidence to address\nthe delegate\'s concern. Disposition +1.', {
      ...FONT, fontSize: '9px', color: CLR.grey, lineSpacing: 3
    });
    ay += 36;

    // ── Separator
    this.add.rectangle(ACTION_X + ACTION_W / 2, ay + 2, ACTION_W - 16, 1, CLR.border);
    ay += 10;

    // ── CALL FAVOUR ───────────────────────────────────────────────────────────────
    this.add.text(ax, ay, '[ CALL FAVOUR ]', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    ay += 14;

    this._favourBtn = this.add.text(ax, ay, `+${FAVOUR_STRESS_COST} Politician Stress`, {
      ...FONT, fontSize: '12px', color: CLR.amber,
      backgroundColor: '#1a2e3e', padding: { x: 10, y: 6 }
    }).setInteractive();
    this._favourBtn.on('pointerdown', () => { if (this._actionEnabled.favour) this._doCallFavour(); });
    ay += 34;

    this.add.text(ax, ay, 'Have a politician personally intervene.\nOnly works on delegates at exactly -1.', {
      ...FONT, fontSize: '9px', color: CLR.grey, lineSpacing: 3
    });
    ay += 36;

    // ── Separator
    this.add.rectangle(ACTION_X + ACTION_W / 2, ay + 2, ACTION_W - 16, 1, CLR.border);
    ay += 12;

    // ── Status hint ───────────────────────────────────────────────────────────────
    this._hintText = this.add.text(ax, ay, 'Select a delegate to enable actions.', {
      ...FONT, fontSize: '9px', color: CLR.grey, wordWrap: { width: ACTION_W - 20 }, lineSpacing: 2
    });
    ay += 28;

    // ── PROCEED TO VOTE ──────────────────────────────────────────────────────────
    const proceedY = CARD_AREA_B - 46;
    this.add.rectangle(ACTION_X + ACTION_W / 2, proceedY + 2, ACTION_W - 14, 1, CLR.border);
    this._proceedBtn = this.add.text(ax, proceedY + 10, '[ PROCEED TO VOTE ]', {
      ...FONT, fontSize: '14px', color: CLR.amber,
      backgroundColor: '#1a2233', padding: { x: 12, y: 8 }
    }).setInteractive();
    this._proceedBtn.on('pointerover', () => this._proceedBtn.setColor('#ffffff'));
    this._proceedBtn.on('pointerout',  () => this._proceedBtn.setColor(CLR.amber));
    this._proceedBtn.on('pointerdown', () => this._executeVote());
  }

  /** Refresh button colors and enabled states based on current game state + selection. */
  _refreshActionPanel() {
    const state    = getGameState();
    const selIdx   = this._selectedDelegateIdx;
    const hasAP    = this._ap > 0;
    const hasD     = selIdx !== null;
    const delegate = hasD ? this._delegates[selIdx] : null;

    // LOBBY: needs AP, a delegate selected, enough funding
    const canLobby = hasAP && hasD && state.resources.funding.current >= LOBBY_COST
                     && (delegate?.disposition ?? -999) < 3;
    this._actionEnabled.lobby = canLobby;
    this._lobbyBtn.setColor(canLobby ? CLR.amber : CLR.disabled);
    this._lobbyBtn.setBackgroundColor(canLobby ? '#1a2e3e' : '#111a22');

    // BRIEF: needs AP, delegate selected, unresolved concern, enough intel
    const canBrief = hasAP && hasD && !delegate?.concernResolved
                     && state.resources.intel.current >= BRIEF_COST
                     && (delegate?.disposition ?? -999) < 3;
    this._actionEnabled.brief = canBrief;
    this._briefBtn.setColor(canBrief ? CLR.amber : CLR.disabled);
    this._briefBtn.setBackgroundColor(canBrief ? '#1a2e3e' : '#111a22');

    // CALL FAVOUR: needs AP, delegate at exactly -1, available politician (stress < 80)
    const hasAvailPolitician = state.personnel.roster.some(
      p => p.active && p.role === 'politician' && (p.stress || 0) < 80
    );
    const canFavour = hasAP && hasD && (delegate?.disposition ?? 0) === -1 && hasAvailPolitician;
    this._actionEnabled.favour = canFavour;
    this._favourBtn.setColor(canFavour ? CLR.amber : CLR.disabled);
    this._favourBtn.setBackgroundColor(canFavour ? '#1a2e3e' : '#111a22');

    // Hint text
    const hintParts = [];
    if (!hasAP)  hintParts.push('No action points remaining.');
    else if (!hasD) hintParts.push('Select a delegate to enable actions.');
    else {
      if (!canLobby && !canBrief && !canFavour) hintParts.push('No valid actions for this delegate.');
      if (!canLobby && state.resources.funding.current < LOBBY_COST)
        hintParts.push(`Need ${LOBBY_COST} Funding to Lobby.`);
      if (!canBrief && state.resources.intel.current < BRIEF_COST)
        hintParts.push(`Need ${BRIEF_COST} Intel to Brief.`);
      if (delegate?.concernResolved) hintParts.push('Concern already resolved.');
    }
    this._hintText.setText(hintParts.length ? hintParts.join(' ') : `${delegate.nation} selected.`);

    // AP display
    this._updateAPDisplay();
  }

  // ─── Footer (action log) ──────────────────────────────────────────────────────

  _buildFooter() {
    this.add.text(14, H - FOOTER_H + 8, 'ACTION LOG:', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    this._logText = this.add.text(14, H - FOOTER_H + 22, '', {
      ...FONT, fontSize: '10px', color: CLR.ltGrey,
      wordWrap: { width: ACTION_X - 24 }, lineSpacing: 2
    });

    // Vote count preview in footer (right side)
    this.add.text(ACTION_X + 4, H - FOOTER_H + 8, 'PROJECTED VOTE:', {
      ...FONT, fontSize: '10px', color: CLR.grey
    });
    this._votePreviewText = this.add.text(ACTION_X + 4, H - FOOTER_H + 22, '', {
      ...FONT, fontSize: '12px', color: CLR.white
    });
    this._refreshVotePreview();
  }

  _logAction(msg) {
    this._actionsLog.push(msg);
    // Show last 2 lines in footer
    const display = this._actionsLog.slice(-2).map(l => `>> ${l}`).join('\n');
    this._logText.setText(display);
  }

  _refreshVotePreview() {
    const yesCount = this._delegates.filter(d => d.disposition >= 0).length;
    const noCount  = 8 - yesCount;
    const tier     = computeVoteTier(yesCount);
    const tierDef  = VOTE_TIERS[tier];
    this._votePreviewText.setText(`${yesCount} YES — ${noCount} NO  (${tierDef.label})`);
    this._votePreviewText.setColor(tierDef.color);
  }

  // ─── Card refresh ─────────────────────────────────────────────────────────────

  _refreshAllCards() {
    this._delegates.forEach((_, i) => this._refreshCard(i));
  }

  _refreshCard(i) {
    const delegate = this._delegates[i];
    const refs     = this._cardRefs[i];
    if (!refs) return;

    // Disposition bar
    const col = i % CARD_COLS;
    const row = Math.floor(i / CARD_COLS);
    const cx  = GRID_LEFT + col * (CARD_W + CARD_GAP);
    const cy  = CARD_AREA_Y + row * (CARD_H + CARD_GAP);
    const barX = cx + Math.floor((CARD_W - BAR_TOTAL_W) / 2);
    const barY = cy + 38;
    this._drawDispositionBar(refs.dispGfx, barX, barY, delegate.disposition);

    // Disposition number
    const dispStr = delegate.disposition > 0 ? `+${delegate.disposition}` : `${delegate.disposition}`;
    refs.dispText.setText(dispStr);
    refs.dispText.setColor(delegate.disposition > 0 ? CLR.teal : delegate.disposition < 0 ? CLR.red : CLR.grey);

    // Vote indicator
    const voteLabel = delegate.disposition >= 0 ? '[ YES ]' : '[ NO  ]';
    const voteColor = delegate.disposition >= 0 ? CLR.green : CLR.red;
    refs.voteText.setText(voteLabel).setColor(voteColor);

    // Disposition label
    refs.dispLabelText.setText(this._dispositionLabel(delegate.disposition));
    refs.dispLabelText.setColor(delegate.disposition >= 0 ? CLR.teal : CLR.red);

    // Concern text color (struck through visually via colour change)
    refs.concernText.setColor(delegate.concernResolved ? CLR.grey : CLR.ltGrey);

    // Border
    this._updateCardBorder(i);
  }

  _updateCardBorder(i) {
    const refs = this._cardRefs[i];
    if (!refs) return;
    if (i === this._selectedDelegateIdx) {
      refs.bgRect.setStrokeStyle(2, CLR.selBdr);
      return;
    }
    const d = this._delegates[i].disposition;
    if (d < 0)   refs.bgRect.setStrokeStyle(2, CLR.hostBdr);
    else if (d > 0) refs.bgRect.setStrokeStyle(2, CLR.friendBdr);
    else         refs.bgRect.setStrokeStyle(2, CLR.neutralBdr);
  }

  // ─── Delegate selection ───────────────────────────────────────────────────────

  _selectDelegate(i) {
    const prev = this._selectedDelegateIdx;
    this._selectedDelegateIdx = (prev === i) ? null : i;  // toggle
    if (prev !== null) this._updateCardBorder(prev);
    if (this._selectedDelegateIdx !== null) this._updateCardBorder(i);
    this._refreshActionPanel();
  }

  // ─── Actions ──────────────────────────────────────────────────────────────────

  _spendAP() {
    this._ap = Math.max(0, this._ap - 1);
    this._updateAPDisplay();
  }

  _doLobby() {
    const state    = getGameState();
    const delegate = this._delegates[this._selectedDelegateIdx];

    state.resources.funding.current = Math.max(0,
      Math.round((state.resources.funding.current - LOBBY_COST) * 10) / 10
    );
    delegate.disposition = Math.min(3, delegate.disposition + 1);
    this._spendAP();
    this._logAction(`LOBBY → ${delegate.nation}: disposition ${delegate.disposition > 0 ? '+' : ''}${delegate.disposition}`);
    this._refreshCard(this._selectedDelegateIdx);
    this._clearDelegateSelection();
    this._refreshActionPanel();
    this._refreshVotePreview();
  }

  _doBrief() {
    const state    = getGameState();
    const delegate = this._delegates[this._selectedDelegateIdx];

    state.resources.intel.current = Math.max(0,
      Math.round((state.resources.intel.current - BRIEF_COST) * 10) / 10
    );
    delegate.concernResolved = true;
    delegate.disposition     = Math.min(3, delegate.disposition + 1);
    this._spendAP();
    this._logAction(`BRIEF → ${delegate.nation}: concern resolved, disposition ${delegate.disposition > 0 ? '+' : ''}${delegate.disposition}`);
    this._refreshCard(this._selectedDelegateIdx);
    this._clearDelegateSelection();
    this._refreshActionPanel();
    this._refreshVotePreview();
  }

  _doCallFavour() {
    const state    = getGameState();
    const delegate = this._delegates[this._selectedDelegateIdx];

    // Find the lowest-stress active politician
    const politician = state.personnel.roster
      .filter(p => p.active && p.role === 'politician' && (p.stress || 0) < 80)
      .sort((a, b) => (a.stress || 0) - (b.stress || 0))[0];

    if (!politician) return;

    politician.stress = Math.min(100, (politician.stress || 0) + FAVOUR_STRESS_COST);
    delegate.disposition = 0;   // flip from -1 to 0
    this._spendAP();
    this._logAction(`CALL FAVOUR → ${delegate.nation}: ${politician.name} intervenes (+${FAVOUR_STRESS_COST} stress)`);
    this._refreshCard(this._selectedDelegateIdx);
    this._clearDelegateSelection();
    this._refreshActionPanel();
    this._refreshVotePreview();
  }

  _clearDelegateSelection() {
    const prev = this._selectedDelegateIdx;
    this._selectedDelegateIdx = null;
    if (prev !== null) this._updateCardBorder(prev);
  }

  // ─── Vote ────────────────────────────────────────────────────────────────────

  _executeVote() {
    const state    = getGameState();
    const voteFor  = this._delegates.filter(d => d.disposition >= 0).length;
    const tier     = computeVoteTier(voteFor);
    const effects  = applyVoteResult(tier, state);
    recordSession(this._era, voteFor, tier, [...this._actionsLog], state);

    playSFX(tier === 'fail' ? 'fail' : 'vote');
    this._buildVoteResultOverlay(tier, voteFor, effects);
  }

  _buildVoteResultOverlay(tier, voteFor, effectSummary) {
    const tierDef = VOTE_TIERS[tier];

    // Dim overlay
    const overlay = this.add.rectangle(W / 2, H / 2, W, H, 0x000000, 0.82).setDepth(20);
    overlay.setInteractive();   // blocks clicks on cards behind it

    // Panel
    const pw = 640, ph = 340;
    const px = (W - pw) / 2, py = (H - ph) / 2;
    this.add.rectangle(px + pw / 2, py + ph / 2, pw, ph, 0x0f2233)
      .setStrokeStyle(3, Phaser.Display.Color.HexStringToColor(tierDef.color.slice(1)).color)
      .setDepth(21);

    let ty = py + 24;

    // Title
    this.add.text(px + pw / 2, ty, tierDef.label, {
      ...FONT, fontSize: '26px', color: tierDef.color
    }).setOrigin(0.5, 0).setDepth(21);
    ty += 40;

    // Vote count
    const noCount = 8 - voteFor;
    this.add.text(px + pw / 2, ty, `${voteFor} — ${noCount}  in favour`, {
      ...FONT, fontSize: '18px', color: CLR.white
    }).setOrigin(0.5, 0).setDepth(21);
    ty += 32;

    // Separator
    this.add.rectangle(px + pw / 2, ty + 4, pw - 40, 1, 0x2a4a6a).setDepth(21);
    ty += 16;

    // Delegate vote list (two columns)
    const leftX  = px + 24;
    const rightX = px + pw / 2 + 8;
    this._delegates.forEach((d, i) => {
      const col  = i < 4 ? leftX : rightX;
      const yOff = ty + (i % 4) * 16;
      const mark = d.disposition >= 0 ? '✓' : '✗';
      const clr  = d.disposition >= 0 ? CLR.green : CLR.red;
      this.add.text(col, yOff, `${mark} ${d.flag} ${d.nation}`, {
        ...FONT, fontSize: '10px', color: clr
      }).setDepth(21);
    });
    ty += 72;

    // Effect summary
    this.add.text(px + pw / 2, ty, effectSummary, {
      ...FONT, fontSize: '12px', color: CLR.ltGrey
    }).setOrigin(0.5, 0).setDepth(21);
    ty += 28;

    // Return button
    const isFail    = (tier === 'fail');
    const btnLabel  = isFail ? '[ GAME OVER ]' : '[ RETURN TO COMMAND ]';
    const btnColor  = isFail ? CLR.red : CLR.amber;
    const retBtn    = this.add.text(px + pw / 2, ty + 8, btnLabel, {
      ...FONT, fontSize: '16px', color: btnColor,
      backgroundColor: isFail ? '#2a0000' : '#1a2233',
      padding: { x: 18, y: 10 }
    }).setOrigin(0.5, 0).setDepth(21).setInteractive();
    retBtn.on('pointerover', () => retBtn.setColor('#ffffff'));
    retBtn.on('pointerout',  () => retBtn.setColor(btnColor));
    retBtn.on('pointerdown', () => this._returnToCommand(tier, voteFor));
  }

  // ─── Exit ────────────────────────────────────────────────────────────────────

  _returnToCommand(tier, voteFor) {
    const state = getGameState();
    saveGame(state);   // persist vote effects before switching scene
    stopAmbient(0.8);  // fade out council drone
    this.scene.start('CommandView', { fromCouncil: true, councilTier: tier, voteFor });
  }
}
