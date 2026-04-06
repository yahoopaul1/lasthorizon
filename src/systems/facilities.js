/**
 * facilities.js
 * All logic for building, upgrading, and querying facilities on the grid.
 *
 * Phase 3 rework: construction is now a two-phase process.
 *   1. queueConstruction / queueUpgrade  — validates, deducts cost, records a
 *      pending project in state.projects.construction.  Returns immediately
 *      without advancing time so the player can queue other projects in
 *      parallel (research, operations).
 *   2. completeConstruction              — called by advanceTime() when the
 *      project's completesAtYear has been reached.  Actually creates / levels
 *      up the facility.
 *
 * No dependency on timeline.js — time management lives in timeline.js only.
 */

import FACILITY_DEFS_RAW from '../data/facilities.json';
import { spendResource } from './resources.js';

// ─── Static definitions ───────────────────────────────────────────────────────

/** Keyed by type string for fast lookups. */
const FACILITY_DEFS = Object.fromEntries(
  FACILITY_DEFS_RAW.map(def => [def.type, def])
);

export function getFacilityDef(type) {
  return FACILITY_DEFS[type] || null;
}

/** All 6 facility type definitions in order (for the build menu). */
export const ALL_FACILITY_TYPES = FACILITY_DEFS_RAW.map(d => d.type);

// ─── Colours ──────────────────────────────────────────────────────────────────

export const FACILITY_COLORS = {
  research_lab:         0x1e4a4a,
  field_ops_center:     0x4a2010,
  simulation_chamber:   0x2d1a4a,
  council_hall:         0x4a3c10,
  personnel_academy:    0x1a4a2d,
  fabrication_bay:      0x4a1a1a,
  // Phase 4 additions
  communications_array: 0x1a2a4a,
  medical_bay:          0x3a1a3a,
  armory:               0x3a2810,
  power_grid:           0x0a3a10
};

export const FACILITY_ACCENT_COLORS = {
  research_lab:         0x4ecdc4,
  field_ops_center:     0xe07040,
  simulation_chamber:   0x9060e0,
  council_hall:         0xe0c040,
  personnel_academy:    0x40e080,
  fabrication_bay:      0xe04040,
  // Phase 4 additions
  communications_array: 0x4080e0,
  medical_bay:          0xc060c0,
  armory:               0xe09040,
  power_grid:           0x40c040
};

// ─── Grid queries ─────────────────────────────────────────────────────────────

export function getGridCell(col, row, state) {
  const placement = state.facilities.grid.find(p => p.col === col && p.row === row);
  if (!placement) return null;
  return state.facilities.built.find(f => f.id === placement.facilityId) || null;
}

export function getPlacementForFacility(facilityId, state) {
  return state.facilities.grid.find(p => p.facilityId === facilityId) || null;
}

// ─── Affordability ────────────────────────────────────────────────────────────

export function canAffordBuild(type, state) {
  const def = getFacilityDef(type);
  if (!def) return false;
  return state.resources.funding.current >= def.buildCostFunding;
}

export function canAffordUpgrade(facilityId, state) {
  const facility = state.facilities.built.find(f => f.id === facilityId);
  if (!facility) return false;
  const def = getFacilityDef(facility.type);
  if (!def) return false;
  if (facility.level >= def.maxLevel) return false;
  return state.resources.funding.current >= def.upgradeCostFunding;
}

// ─── Construction project queries ─────────────────────────────────────────────

/** True if the construction slot is currently occupied. */
export function hasPendingConstruction(state) {
  return !!(state.projects?.construction);
}

/** Return the active construction project, or null. */
export function getConstructionProject(state) {
  return state.projects?.construction || null;
}

// ─── Internal year-roll helper ────────────────────────────────────────────────

function _rollYears(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// ─── Queue: Build ─────────────────────────────────────────────────────────────

/**
 * Queue a new facility construction project.
 *
 * Validates, deducts funding, and records the project in
 * state.projects.construction.  Does NOT advance time — the player controls
 * when time moves via the advance buttons.
 *
 * Returns { success: true, label, yearCost, completesAtYear }
 *      or { success: false, reason }
 */
export function queueConstruction(type, col, row, state) {
  const def = getFacilityDef(type);
  if (!def) return { success: false, reason: `Unknown facility type: ${type}` };

  if (getGridCell(col, row, state)) {
    return { success: false, reason: 'Cell is already occupied.' };
  }

  if (hasPendingConstruction(state)) {
    return { success: false, reason: 'Construction slot is busy — wait for current project to complete.' };
  }

  if (!canAffordBuild(type, state)) {
    return {
      success: false,
      reason: `Insufficient funding. Need ${def.buildCostFunding}, have ${Math.floor(state.resources.funding.current)}.`
    };
  }

  // Deduct funding immediately (committed resource)
  spendResource('funding', def.buildCostFunding, state);

  const facilityId    = `${type}_${Date.now()}`;
  const yearCost      = _rollYears(def.buildCostYears.min, def.buildCostYears.max);
  const completesAtYear = state.timeline.currentYear + yearCost;

  state.projects.construction = {
    type:           'build',
    facilityType:   type,
    facilityId,
    col,
    row,
    label:          def.name,
    startYear:      state.timeline.currentYear,
    completesAtYear
  };

  return { success: true, label: def.name, yearCost, completesAtYear };
}

// ─── Queue: Upgrade ───────────────────────────────────────────────────────────

/**
 * Queue a facility upgrade project.
 *
 * Same pattern as queueConstruction: validates, deducts cost, records project.
 *
 * Returns { success: true, label, yearCost, completesAtYear }
 *      or { success: false, reason }
 */
export function queueUpgrade(facilityId, state) {
  const facility = state.facilities.built.find(f => f.id === facilityId);
  if (!facility) return { success: false, reason: 'Facility not found.' };

  const def = getFacilityDef(facility.type);
  if (!def) return { success: false, reason: 'No definition for this facility type.' };

  if (facility.level >= def.maxLevel) {
    return { success: false, reason: `Already at maximum level (${def.maxLevel}).` };
  }

  if (hasPendingConstruction(state)) {
    return { success: false, reason: 'Construction slot is busy — wait for current project to complete.' };
  }

  if (!canAffordUpgrade(facilityId, state)) {
    return {
      success: false,
      reason: `Insufficient funding. Need ${def.upgradeCostFunding}, have ${Math.floor(state.resources.funding.current)}.`
    };
  }

  spendResource('funding', def.upgradeCostFunding, state);

  const yearCost      = _rollYears(2, 5);   // upgrade_facility action cost range
  const completesAtYear = state.timeline.currentYear + yearCost;

  state.projects.construction = {
    type:           'upgrade',
    facilityId,
    label:          `Upgrade ${facility.name} to Lv${facility.level + 1}`,
    startYear:      state.timeline.currentYear,
    completesAtYear
  };

  return { success: true, label: state.projects.construction.label, yearCost, completesAtYear };
}

// ─── Complete construction ────────────────────────────────────────────────────

/**
 * Complete the active construction project.
 * Called by timeline.js when state.timeline.currentYear >= project.completesAtYear.
 *
 * Returns { type, facility } or null if no project was active.
 */
export function completeConstruction(state) {
  const project = state.projects?.construction;
  if (!project) return null;

  if (project.type === 'build') {
    const def = getFacilityDef(project.facilityType);
    const facility = {
      id:                project.facilityId,
      type:              project.facilityType,
      level:             1,
      name:              def ? def.name : project.facilityType,
      builtYear:         state.timeline.currentYear,
      assignedPersonnel: [],
      condition:         100   // starts fully maintained; degrades over time
    };
    state.facilities.built.push(facility);
    state.facilities.grid.push({ facilityId: facility.id, col: project.col, row: project.row });
    state.projects.construction = null;
    return { type: 'build', facility };

  }

  if (project.type === 'upgrade') {
    const facility = state.facilities.built.find(f => f.id === project.facilityId);
    if (facility) facility.level += 1;
    state.projects.construction = null;
    return { type: 'upgrade', facility: facility || null };
  }

  state.projects.construction = null;
  return null;
}

// ─── Grid initialisation helper ───────────────────────────────────────────────

export function ensureStartingPlacement(state) {
  if (state.facilities.grid.length === 0 && state.facilities.built.length > 0) {
    const first = state.facilities.built[0];
    state.facilities.grid.push({ facilityId: first.id, col: 0, row: 0 });
  }
}

// ─── Rush construction ────────────────────────────────────────────────────────

/**
 * Spend extra Funding to halve the remaining construction time.
 * Cost = max(100, ceil(remainingYears × 60)) funding.
 * Reduces completesAtYear by half the remaining years (min 1 year left after rush).
 *
 * Returns { success, newETA, reduction, rushCost }
 *      or { success: false, reason }
 */
export function rushConstruction(state) {
  const project = state.projects?.construction;
  if (!project) return { success: false, reason: 'No construction in progress.' };

  const currentYear = state.timeline.currentYear;
  const remaining   = Math.max(1, project.completesAtYear - currentYear);
  const rushCost    = Math.max(100, Math.ceil(remaining * 60));

  if (state.resources.funding.current < rushCost) {
    return { success: false, reason: `Rush requires ${rushCost} funding — insufficient.` };
  }

  spendResource('funding', rushCost, state);

  const reduction         = Math.max(1, Math.floor(remaining / 2));
  project.completesAtYear = Math.max(currentYear + 1, project.completesAtYear - reduction);

  return { success: true, newETA: project.completesAtYear, reduction, rushCost };
}

// ─── Personnel assignment ─────────────────────────────────────────────────────

/**
 * Assign a personnel member to a facility.
 * If the person is already assigned elsewhere, they are moved automatically.
 * A person can only be assigned to one facility at a time.
 *
 * Returns { success: true } or { success: false, reason }
 */
export function assignPersonnel(personnelId, facilityId, state) {
  const facility = state.facilities.built.find(f => f.id === facilityId);
  if (!facility) return { success: false, reason: 'Facility not found.' };

  const person = state.personnel.roster.find(p => p.id === personnelId && p.active);
  if (!person) return { success: false, reason: 'Personnel not found or inactive.' };

  if (facility.assignedPersonnel.includes(personnelId)) {
    return { success: false, reason: 'Already assigned to this facility.' };
  }

  // Remove from any other facility first (one facility per person)
  for (const f of state.facilities.built) {
    const idx = f.assignedPersonnel.indexOf(personnelId);
    if (idx >= 0) f.assignedPersonnel.splice(idx, 1);
  }

  facility.assignedPersonnel.push(personnelId);
  return { success: true };
}

/**
 * Remove a personnel member from a facility's assigned roster.
 * Returns { success: true } or { success: false, reason }
 */
export function unassignPersonnel(personnelId, facilityId, state) {
  const facility = state.facilities.built.find(f => f.id === facilityId);
  if (!facility) return { success: false, reason: 'Facility not found.' };

  const idx = facility.assignedPersonnel.indexOf(personnelId);
  if (idx < 0) return { success: false, reason: 'Person is not assigned here.' };

  facility.assignedPersonnel.splice(idx, 1);
  return { success: true };
}

// ─── Rate summary helper ──────────────────────────────────────────────────────

export function formatFacilityRates(facility) {
  const def = getFacilityDef(facility.type);
  if (!def || !def.resourceRates) return 'No output';
  const entries = Object.entries(def.resourceRates);
  if (entries.length === 0) return 'Passive unlock';
  return entries
    .map(([key, rate]) => `+${rate * facility.level} ${_resourceLabel(key)}/yr`)
    .join('  ');
}

const RESOURCE_LABELS = {
  sp:           'SP',
  intel:        'Intel',
  funding:      'Funding',
  publicMorale: 'Morale',
  readiness:    'Readiness'
};

function _resourceLabel(key) {
  return RESOURCE_LABELS[key] || key;
}

// ─── Facility deterioration ───────────────────────────────────────────────────

/**
 * Degrade the condition of all built facilities over time.
 * Each facility loses 0.1 condition per year (range 0–100).
 * Condition acts as an output multiplier in recalculateRates.
 * Called by timeline.js on every advanceTime().
 */
export function deteriorateFacilities(years, state) {
  const DECAY_PER_YEAR = 0.1;
  for (const facility of state.facilities.built) {
    if (facility.condition === undefined) facility.condition = 100;
    facility.condition = Math.max(0, facility.condition - DECAY_PER_YEAR * years);
    facility.condition = Math.round(facility.condition * 10) / 10;
  }
}

/**
 * Restore a facility to 100% condition by spending Funding.
 * Cost scales with how deteriorated the facility is (min 50 Funding).
 *
 * Returns { success: true, cost }
 *      or { success: false, reason }
 */
export function maintainFacility(facilityId, state) {
  const facility = state.facilities.built.find(f => f.id === facilityId);
  if (!facility) return { success: false, reason: 'Facility not found.' };

  const condition = facility.condition ?? 100;
  if (condition >= 99) return { success: false, reason: 'Facility is already in optimal condition.' };

  // 3 funding per % of condition lost, minimum 50
  const cost = Math.max(50, Math.ceil((100 - condition) * 3));

  if (state.resources.funding.current < cost) {
    return { success: false, reason: `Maintenance requires ${cost} Funding — insufficient.` };
  }

  spendResource('funding', cost, state);
  facility.condition = 100;
  return { success: true, cost };
}
