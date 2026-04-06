/**
 * operations.js
 * Covert mission system for The Last Horizon.
 *
 * Operations use the state.projects.operations slot (Phase 4).
 * They require a Field Operations Center and consume Intel upfront.
 * Each mission runs for 1–5 years and resolves with a success/fail roll.
 *
 * State shape used:
 *   state.projects.operations — null | {
 *     operationId, label, startYear, completesAtYear, yearCost
 *   }
 */

import OPERATIONS_DATA from '../data/operations.json';
import { spendResource, addResource } from './resources.js';
import { recruitPerson } from './personnel.js';

// ─── Data helpers ──────────────────────────────────────────────────────────────

export const ALL_OPERATIONS = OPERATIONS_DATA;

export function getOperationDef(id) {
  return OPERATIONS_DATA.find(op => op.id === id) || null;
}

/**
 * Return all operations available in the current era.
 */
export function getAvailableOperations(era) {
  return OPERATIONS_DATA.filter(op => op.era.includes(era));
}

/**
 * Randomly sample `count` era-eligible operations (Fisher-Yates shuffle).
 * If fewer than `count` are eligible, returns all eligible ones.
 * Used by the UI to show a rotating 3-mission selection.
 */
export function sampleOperations(era, count = 3) {
  const eligible = getAvailableOperations(era);
  if (eligible.length <= count) return eligible;
  const arr = [...eligible];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, count);
}

// ─── Validation ────────────────────────────────────────────────────────────────

export function canQueueOperation(id, state) {
  const def = getOperationDef(id);
  if (!def) return false;
  if (state.projects?.operations) return false;
  if (!state.facilities.built.some(f => f.type === 'field_ops_center')) return false;
  if (state.resources.intel.current < def.intelCost) return false;
  return true;
}

// ─── Queue ─────────────────────────────────────────────────────────────────────

/**
 * Queue a covert operation.
 * Deducts Intel immediately and records the project in state.projects.operations.
 * Year cost is rolled from the operation's yearRange definition.
 *
 * Returns { success, label, completesAtYear, yearCost }
 *      or { success: false, reason }
 */
export function queueOperation(id, state) {
  const def = getOperationDef(id);
  if (!def) return { success: false, reason: 'Unknown operation.' };

  if (!state.facilities.built.some(f => f.type === 'field_ops_center')) {
    return { success: false, reason: 'Requires a Field Operations Center.' };
  }

  if (state.projects?.operations) {
    return { success: false, reason: 'Operations slot is already busy.' };
  }

  if (state.resources.intel.current < def.intelCost) {
    return {
      success: false,
      reason: `Need ${def.intelCost} Intel, have ${Math.floor(state.resources.intel.current)}.`
    };
  }

  spendResource('intel', def.intelCost, state);

  const yearCost = Math.floor(
    Math.random() * (def.yearRange.max - def.yearRange.min + 1)
  ) + def.yearRange.min;
  const completesAtYear = state.timeline.currentYear + yearCost;

  state.projects.operations = {
    operationId:    id,
    label:          def.name,
    startYear:      state.timeline.currentYear,
    completesAtYear,
    yearCost
  };

  return { success: true, label: def.name, completesAtYear, yearCost };
}

// ─── Complete ──────────────────────────────────────────────────────────────────

/**
 * Complete the active operation.
 * Called by timeline.js when currentYear >= completesAtYear.
 *
 * Rolls success/fail, applies effects, handles special effects (e.g. recruit).
 *
 * Returns {
 *   success, label, operationId, effects, specialResult
 * } or null if no operation was active.
 */
export function completeOperation(state) {
  const project = state.projects?.operations;
  if (!project) return null;

  const def = getOperationDef(project.operationId);
  state.projects.operations = null;

  if (!def) return { success: false, label: project.label, operationId: project.operationId };

  const success = Math.random() < def.successChance;
  const effects = success ? (def.effects || {}) : (def.failEffects || {});

  // Apply resource effects
  for (const [key, delta] of Object.entries(effects)) {
    if (state.resources[key] !== undefined) {
      addResource(key, delta, state);
    }
  }

  // Special effects on success only
  let specialResult = null;
  if (success && def.specialEffect === 'recruit') {
    // Recruit a random specialist at a moderate skill level
    const roles    = ['scientist', 'engineer', 'agent', 'politician'];
    const role     = roles[Math.floor(Math.random() * roles.length)];
    const person   = recruitPerson(role, state, { skillLevel: 2 });
    specialResult  = { type: 'recruit', person };
  }

  return {
    success,
    label:       def.name,
    operationId: def.id,
    effects,
    specialResult
  };
}
