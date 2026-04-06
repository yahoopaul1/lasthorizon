/**
 * timeline.js
 * The core time-advance engine.
 *
 * Time in The Last Horizon is event-driven: it advances only when the player
 * takes meaningful actions. Each action type carries a year-cost range defined
 * in ACTION_COSTS. Calling advanceTime(years) is the single entry point for
 * all time progression.
 *
 * Era definitions (from GDD §3.1):
 *   Era 1 — The Quiet Build   : 400–300 years remaining
 *   Era 2 — The Long Game     : 300–150 years remaining
 *   Era 3 — The Reckoning     : 150–50  years remaining
 *   Era 4 — The Final Stand   :  50–0   years remaining
 */

import { getGameState } from './gamestate.js';
import { applyResourceTick } from './resources.js';
import { agePersonnel, checkRecruitment } from './personnel.js';
import { checkEventTriggers, hasPendingEvent } from './events.js';
import { completeResearch } from './research.js';
import { completeConstruction, deteriorateFacilities } from './facilities.js';
import { completeOperation } from './operations.js';

// ─── Era definitions ──────────────────────────────────────────────────────────

export const ERAS = [
  { era: 1, name: 'The Quiet Build',  minExclusive: 300, maxInclusive: 400 },
  { era: 2, name: 'The Long Game',    minExclusive: 150, maxInclusive: 300 },
  { era: 3, name: 'The Reckoning',    minExclusive: 50,  maxInclusive: 150 },
  { era: 4, name: 'The Final Stand',  minExclusive: 0,   maxInclusive: 50  }
];

export function getEraForYearsRemaining(yearsRemaining) {
  if (yearsRemaining <= 0) return ERAS[3]; // Era 4
  return ERAS.find(e => yearsRemaining > e.minExclusive && yearsRemaining <= e.maxInclusive) || ERAS[0];
}

export function getEraNumber(yearsRemaining) {
  return getEraForYearsRemaining(yearsRemaining).era;
}

// ─── Action year-costs ────────────────────────────────────────────────────────

/**
 * Year-cost ranges for each player action type.
 * Phase 2+ systems pass the appropriate key when calling advanceTime.
 * The dev panel uses these as a reference.
 */
export const ACTION_COSTS = {
  build_facility:    { min: 3, max: 8  },
  upgrade_facility:  { min: 2, max: 5  },
  research_node:     { min: 5, max: 20 },
  covert_mission:    { min: 1, max: 3  },
  council_session:   { min: 1, max: 2  },
  recruit_personnel: { min: 1, max: 2  }
};

/** Roll a random year cost for a given action type. */
export function rollActionCost(actionType) {
  const range = ACTION_COSTS[actionType];
  if (!range) return 1;
  return Math.floor(Math.random() * (range.max - range.min + 1)) + range.min;
}

// ─── Main advance function ────────────────────────────────────────────────────

/**
 * Advance game time by `years` years.
 *
 * Order of operations:
 *   1. Apply resource income for `years`
 *   2. Age all active personnel; collect retirements
 *   3. Advance the clock (yearsRemaining, currentYear, totalYearsElapsed)
 *   4. Detect era transitions
 *   5. Check for newly triggered events; queue first as pendingResponse
 *
 * Returns a result object that callers (scenes, tests) can inspect:
 *   { eraChanged, previousEra, newEra, eraName, firedEvents, retiredPersonnel, invasionReached }
 *
 * NOTE: If there is already a pendingResponse event, advanceTime is a no-op
 * and returns null. The caller must resolve the pending event first.
 */
export function advanceTime(years) {
  const state = getGameState();

  if (hasPendingEvent(state)) {
    console.warn('[Timeline] advanceTime blocked — resolve pending event first.');
    return null;
  }

  // 1. Resources + facility deterioration
  applyResourceTick(years, state);
  deteriorateFacilities(years, state);

  // 2. Personnel aging and auto-recruitment
  const retiredPersonnel = agePersonnel(years, state);
  const newRecruits      = checkRecruitment(state);

  // 3. Clock
  const previousEra = state.timeline.currentEra;
  state.timeline.yearsRemaining      = Math.max(0, state.timeline.yearsRemaining - years);
  state.timeline.currentYear        += years;
  state.timeline.totalYearsElapsed  += years;

  // 4. Era transition
  const newEra     = getEraNumber(state.timeline.yearsRemaining);
  const eraChanged = newEra !== previousEra;
  if (eraChanged) {
    state.timeline.currentEra = newEra;
  }

  // 4.5. Complete any projects whose completesAtYear has now been reached.
  //      Both checks use currentYear AFTER the clock advance above.
  const completedResearch = (
    state.research.inProgress?.completesAtYear <= state.timeline.currentYear
  ) ? completeResearch(state) : null;

  const completedConstruction = (
    state.projects?.construction?.completesAtYear <= state.timeline.currentYear
  ) ? completeConstruction(state) : null;

  const completedOperation = (
    state.projects?.operations?.completesAtYear <= state.timeline.currentYear
  ) ? completeOperation(state) : null;

  // 5. Event triggers
  const firedEvents = checkEventTriggers(state);
  if (firedEvents.length > 0 && !hasPendingEvent(state)) {
    // Queue the first fired event; player must resolve it before time advances again
    state.events.pendingResponse = firedEvents[0];
  }

  const invasionReached = state.timeline.yearsRemaining <= 0;

  return {
    eraChanged,
    previousEra,
    newEra:            state.timeline.currentEra,
    eraName:           getEraForYearsRemaining(state.timeline.yearsRemaining).name,
    firedEvents,
    retiredPersonnel,
    newRecruits,
    completedResearch,
    completedConstruction,
    completedOperation,
    invasionReached
  };
}
