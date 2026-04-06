/**
 * events.js
 * Manages the scripted event queue, trigger checking, and player-choice resolution.
 *
 * Event data lives in src/data/events.json.
 * The queue stored in game state is a shallow copy of that data augmented with
 * runtime fields (triggered, pendingChoice).
 *
 * Event object schema (runtime):
 *   id                   : string
 *   name                 : string
 *   era                  : number
 *   triggerYearsRemaining: number  — fires when yearsRemaining falls to/below this
 *   description          : string
 *   choices              : Choice[]
 *   triggered            : boolean — set true once fired (prevents re-fire)
 *
 * Choice schema:
 *   id          : string
 *   label       : string
 *   description : string
 *   effects     : { [resourceKey]: number }   — immediate resource deltas
 *   rateEffects : { [resourceKey]: number }   — permanent perTick adjustments
 *   isDefault   : boolean — used by autoResolveEvent if no player input
 */

import EVENTS_DATA from '../data/events.json';
import { applyEffects } from './resources.js';

// ─── Queue construction ───────────────────────────────────────────────────────

/**
 * Build the runtime event queue from static JSON.
 * Called once during createFreshState().
 */
export function buildEventQueue() {
  return EVENTS_DATA.map(event => ({
    ...event,
    triggered: false
  }));
}

// ─── Trigger checking ─────────────────────────────────────────────────────────

/**
 * Scan the event queue for events whose trigger threshold has been crossed.
 * Called every time advanceTime() runs.
 * Marks matched events as triggered and returns them.
 * Does NOT modify pendingResponse — timeline.js owns that.
 */
export function checkEventTriggers(state) {
  const fired = [];

  for (const event of state.events.queue) {
    if (event.triggered) continue;
    if (state.timeline.yearsRemaining <= event.triggerYearsRemaining) {
      event.triggered = true;
      fired.push(event);
    }
  }

  return fired;
}

// ─── Resolution ───────────────────────────────────────────────────────────────

/**
 * Resolve a player's explicit choice on a pending event.
 *
 * Supports:
 *   choice.probability          — 0–1 roll threshold; omit / ≥1.0 for guaranteed outcome
 *   choice.effects              — resource deltas applied on success (or always if guaranteed)
 *   choice.failEffects          — resource deltas applied on failure
 *   choice.rateEffects          — permanent perTick adjustments (success only)
 *   choice.facilityDestruction  — "random"|"oldest" — destroys a facility on SUCCESS
 *   choice.facilityDestructionOnFail — "random"|"oldest" — destroys a facility on FAILURE
 *
 * Returns a result object used by the UI to display the roll outcome:
 *   { rolled, roll, required, success, appliedEffects, destroyedFacility, choice }
 */
export function resolveEventChoice(event, choiceId, state) {
  const choice = event.choices.find(c => c.id === choiceId);
  if (!choice) {
    console.warn(`[Events] Unknown choice id "${choiceId}" for event "${event.id}"`);
    return { rolled: false, success: true, appliedEffects: {}, destroyedFacility: null, choice: null };
  }

  // ── Probability roll ──────────────────────────────────────────────────────────
  let rolled = false, roll = null, success = true;
  if (choice.probability !== undefined && choice.probability < 1.0) {
    roll    = Math.random();
    success = roll < choice.probability;
    rolled  = true;
  }

  // ── Select which effects apply ────────────────────────────────────────────────
  const appliedEffects     = (success ? choice.effects     : choice.failEffects)  || {};
  const appliedRateEffects = (success ? choice.rateEffects : {})                  || {};

  // Apply immediate resource deltas
  applyEffects(appliedEffects, state);

  // Apply permanent rate adjustments (success only)
  for (const [key, delta] of Object.entries(appliedRateEffects)) {
    if (state.resources[key] !== undefined) {
      state.resources[key].perTick += delta;
    }
  }

  // Set arbitrary game flags
  if (choice.flags) {
    for (const flag of choice.flags) {
      state.flags[flag] = true;
    }
  }

  // ── Facility destruction ──────────────────────────────────────────────────────
  let destroyedFacility = null;
  const destructTarget = success
    ? (choice.facilityDestruction       || null)
    : (choice.facilityDestructionOnFail || null);

  if (destructTarget && state.facilities.built.length > 0) {
    let target = null;
    if (destructTarget === 'random') {
      target = state.facilities.built[Math.floor(Math.random() * state.facilities.built.length)];
    } else if (destructTarget === 'oldest') {
      target = state.facilities.built.reduce((a, b) => a.builtYear < b.builtYear ? a : b);
    }
    if (target) {
      destroyedFacility = { id: target.id, name: target.name };
      state.facilities.built = state.facilities.built.filter(f => f.id !== target.id);
      state.facilities.grid  = state.facilities.grid.filter(g => g.facilityId !== target.id);
    }
  }

  // ── Record in history ─────────────────────────────────────────────────────────
  state.events.history.push({
    id:               event.id,
    name:             event.name,
    year:             state.timeline.currentYear,
    choiceId,
    chosenLabel:      choice.label,
    effects:          appliedEffects,
    rateEffects:      appliedRateEffects,
    success,
    roll,
    destroyedFacility
  });

  state.events.pendingResponse = null;

  return {
    rolled,
    roll,
    required:         rolled ? choice.probability : null,
    success,
    appliedEffects,
    destroyedFacility,
    choice
  };
}

/**
 * Auto-resolve an event using its default choice.
 * Used when the engine must advance past an event without player input
 * (e.g., during future batch-advance mechanics).
 */
export function autoResolveEvent(event, state) {
  const defaultChoice = event.choices.find(c => c.isDefault) || event.choices[0];
  resolveEventChoice(event, defaultChoice.id, state);
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/** Returns true if there is an event waiting for the player to respond to. */
export function hasPendingEvent(state) {
  return state.events.pendingResponse !== null;
}

/** Returns the most recent N events from history. */
export function getRecentHistory(state, n = 5) {
  return state.events.history.slice(-n);
}
