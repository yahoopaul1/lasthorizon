/**
 * gamestate.js
 * Single source of truth for all game state.
 *
 * The state object is a plain, serializable JS object — no class instances,
 * no circular references, no functions. It can be JSON.stringify'd directly
 * into localStorage and parsed back without any post-processing.
 *
 * Top-level shape:
 *   meta        — version, save date, difficulty, play time
 *   timeline    — years remaining, current year, era, total elapsed
 *   resources   — funding, sp, intel, publicMorale, readiness (each: { current, max, perTick })
 *   facilities  — built[], grid[] (grid used by Phase 2 visual layout)
 *   personnel   — roster[], nextId counter
 *   research    — completed[], inProgress, unlocked[]
 *   events      — queue[], history[], pendingResponse
 *   flags       — arbitrary boolean flags set by event choices
 */

import { STARTING_RESOURCES, STARTING_FACILITIES } from './resources.js';
import { createStartingPersonnel } from './personnel.js';
import { buildEventQueue } from './events.js';

// Module-level singleton — mutated in place by all systems.
let _state = null;

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Initialise game state.
 * If `savedState` is provided (from loadGame()), it is adopted as-is.
 * Otherwise a fresh game is created.
 * Returns the active state object.
 */
export function initGameState(savedState = null) {
  if (savedState) {
    // Migrate saves that predate Phase 6 (no council key)
    if (!savedState.council) {
      savedState.council = { sessions: [], currentDelegates: [] };
    }
    if (!savedState.activityLog) {
      savedState.activityLog = [];
    }
    _state = savedState;
  } else {
    _state = createFreshState();
  }
  return _state;
}

/** Return the active state object (mutable reference). */
export function getGameState() {
  if (!_state) throw new Error('[GameState] State not initialised — call initGameState() first.');
  return _state;
}

/**
 * Apply an updater function against the state.
 * Prefer calling system functions directly; use this for one-off patches.
 */
export function patchState(updater) {
  updater(_state);
}

// ─── Fresh state factory ──────────────────────────────────────────────────────

function createFreshState() {
  return {
    meta: {
      version:    '1.0',
      saveDate:   null,
      difficulty: 'director',  // observer | director | commander | last_horizon
      playTime:   0            // total real-world milliseconds (future use)
    },

    timeline: {
      yearsRemaining:    400,
      currentYear:       2031,
      currentEra:        1,
      totalYearsElapsed: 0
    },

    // Deep-copy so mutations don't bleed into the exported constant
    resources: structuredClone(STARTING_RESOURCES),

    facilities: {
      built: structuredClone(STARTING_FACILITIES),
      grid:  []   // Phase 2: { facilityId, col, row } placement records
    },

    personnel: {
      roster:          createStartingPersonnel(),
      nextId:          6,     // IDs 1–5 consumed by starting roster
      lastRecruitYear: 2031   // tracks when the Personnel Academy last produced a recruit
    },

    research: {
      completed: [],
      inProgress: null,     // { nodeId, startYear } — set by startResearch()
      unlocked: [
        'propulsion_basics',
        'weapons_basics',
        'bio_defense_basics'
      ],
      rateBoosts: {}        // { resourceKey: totalDelta } — accumulated from completed nodes
    },

    events: {
      queue:           buildEventQueue(),   // all scripted events, with runtime fields
      history:         [],                  // resolved events
      pendingResponse: null                 // event object waiting for player choice
    },

    projects: {
      // One construction project at a time (build or upgrade).
      // Null when the slot is free.  Populated by queueConstruction / queueUpgrade.
      // Completed by completeConstruction(), called from advanceTime().
      construction: null,  // { type:'build'|'upgrade', label, completesAtYear, ...details }

      // One operations project at a time (covert missions — Phase 4).
      // Locked until a Field Operations Center is built.
      operations: null
    },

    flags: {},  // e.g. { 'signal_suppressed': true }

    council: {
      sessions:         [],   // completed session records (appended by council.js)
      currentDelegates: []    // runtime delegates for the active/upcoming session
    },

    activityLog: []   // timestamped entries: { year, type, text }
  };
}
