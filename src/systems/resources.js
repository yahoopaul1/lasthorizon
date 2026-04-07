/**
 * resources.js
 * Defines the resource model, starting values, facility contribution rates,
 * and functions for ticking/spending/adding resources.
 *
 * All resource keys must match the keys used in gamestate.js and events.json.
 */

// ─── Starting resource values ─────────────────────────────────────────────────

export const STARTING_RESOURCES = {
  funding: {
    current: 500,
    max: null,
    perTick: 0  // computed by recalculateRates each tick
  },
  sp: {
    current: 0,
    max: null,
    perTick: 0
  },
  intel: {
    current: 0,
    max: null,
    perTick: 0
  },
  publicMorale: {
    current: 0,
    max: 100,
    perTick: 0
  },
  readiness: {
    current: 0,
    max: 1000,
    perTick: 0
  }
};

// ─── Starting facilities ───────────────────────────────────────────────────────

export const STARTING_FACILITIES = [
  {
    id: 'lab_01',
    type: 'research_lab',
    level: 1,
    name: 'Research Lab Alpha',
    builtYear: 2031,
    assignedPersonnel: [],
    condition: 100
  }
];

// ─── Per-level resource contributions from each facility type ─────────────────
// Values are multiplied by facility.level when computing rates.

export const FACILITY_RESOURCE_RATES = {
  research_lab:         { sp: 10 },
  field_ops_center:     { intel: 5 },
  simulation_chamber:   { readiness: 0.5 },
  council_hall:         { funding: 20, publicMorale: 0.5 },
  personnel_academy:    {},
  fabrication_bay:      { readiness: 1 },
  // Phase 4 additions
  communications_array: { intel: 8, publicMorale: 0.5 },
  medical_bay:          { publicMorale: 1 },
  armory:               { readiness: 2 },
  power_grid:           { funding: 30 }
};

// Base annual funding stipend from HORIZON's founding coalition (before facilities).
const BASE_FUNDING_PER_YEAR = 30;

// ─── Morale multiplier ────────────────────────────────────────────────────────

/**
 * Returns the economy multiplier applied to all non-morale resources
 * based on the current publicMorale value.
 *   -100 to -50  → 25%
 *    -49 to  -1  → 50%
 *      0 to  10  → 90%
 *     11 to  50  → 100% (no modifier)
 *     51 to 100  → 125%
 */
export function getMoraleMultiplier(morale) {
  if (morale <= -50)  return 0.25;
  if (morale <    0)  return 0.50;
  if (morale <=  10)  return 0.90;
  if (morale <=  50)  return 1.00;
  return 1.25;
}

// ─── Rate recalculation ────────────────────────────────────────────────────────

/**
 * Recalculate perTick for all resources based on current facilities and personnel.
 * Called at the start of every advanceTime() so the display is always current.
 * Mutates state.resources in place.
 */
export function recalculateRates(state) {
  // Reset to zero; BASE_FUNDING is added manually
  for (const resource of Object.values(state.resources)) {
    resource.perTick = 0;
  }
  state.resources.funding.perTick = BASE_FUNDING_PER_YEAR;

  // Facility contributions (scaled by level and condition)
  // condition 0–100 acts as an output multiplier (100% = full output, 50% = half output)
  for (const facility of state.facilities.built) {
    const rates = FACILITY_RESOURCE_RATES[facility.type];
    if (!rates) continue;
    const condMult = (facility.condition ?? 100) / 100;
    for (const [key, rate] of Object.entries(rates)) {
      if (state.resources[key] !== undefined) {
        state.resources[key].perTick += rate * facility.level * condMult;
      }
    }
  }

  // Passive decay: readiness erodes (training/equipment obsolescence) and
  // morale drifts downward (secrecy pressure, slow-burn existential dread).
  // These act as constant sinks that facilities + personnel must counteract.
  state.resources.readiness.perTick   -= 0.3;
  state.resources.publicMorale.perTick -= 0.3;

  // Permanent research rate boosts (accumulated from completed tech nodes)
  const rateBoosts = state.research?.rateBoosts || {};
  for (const [key, delta] of Object.entries(rateBoosts)) {
    if (state.resources[key] !== undefined) {
      state.resources[key].perTick += delta;
    }
  }

  // Personnel contributions (baseline — applies whether assigned or not)
  for (const person of state.personnel.roster) {
    if (!person.active) continue;
    switch (person.role) {
      case 'scientist':
        state.resources.sp.perTick += person.skillLevel * 2;
        break;
      case 'agent':
        state.resources.intel.perTick += person.skillLevel;
        break;
      case 'politician':
        state.resources.publicMorale.perTick += person.skillLevel * 0.5;
        break;
    }
  }

  // Personnel-facility assignment bonuses (20% of base rate × skill level per person)
  // Each assigned person amplifies the facility's primary output.
  for (const facility of state.facilities.built) {
    const baseRates = FACILITY_RESOURCE_RATES[facility.type];
    if (!baseRates || Object.keys(baseRates).length === 0) continue;

    for (const assignedId of (facility.assignedPersonnel || [])) {
      const person = state.personnel.roster.find(p => p.id === assignedId && p.active);
      if (!person) continue;

      for (const [key, baseRate] of Object.entries(baseRates)) {
        if (state.resources[key] !== undefined) {
          state.resources[key].perTick += baseRate * person.skillLevel * 0.2;
        }
      }
    }
  }
}

// ─── Tick application ─────────────────────────────────────────────────────────

/**
 * Apply resource income/change for `years` years of elapsed time.
 * Clamps to [0, max] and rounds to 1 decimal place.
 */
export function applyResourceTick(years, state) {
  recalculateRates(state);

  // Morale multiplier: applies to all resources EXCEPT morale itself
  const mult = getMoraleMultiplier(state.resources.publicMorale.current);

  for (const [key, resource] of Object.entries(state.resources)) {
    if (resource.perTick === 0) continue;
    const delta = key === 'publicMorale'
      ? resource.perTick * years
      : resource.perTick * years * mult;
    resource.current += delta;
    if (resource.max !== null) {
      resource.current = Math.min(resource.current, resource.max);
    }
    // publicMorale floors at -100; all others floor at 0
    resource.current = key === 'publicMorale'
      ? Math.max(-100, resource.current)
      : Math.max(0, resource.current);
    resource.current = Math.round(resource.current * 10) / 10;
  }
}

// ─── Spend / add helpers ──────────────────────────────────────────────────────

/**
 * Deduct `amount` from a resource.
 * Returns true on success, false if funds are insufficient.
 */
export function spendResource(resourceKey, amount, state) {
  const resource = state.resources[resourceKey];
  if (!resource || resource.current < amount) return false;
  resource.current -= amount;
  resource.current = Math.round(resource.current * 10) / 10;
  return true;
}

/**
 * Add `amount` to a resource, respecting max cap.
 */
export function addResource(resourceKey, amount, state) {
  const resource = state.resources[resourceKey];
  if (!resource) return;
  resource.current += amount;
  if (resource.max !== null) {
    resource.current = Math.min(resource.current, resource.max);
  }
  // publicMorale can go negative (down to -100); all others floor at 0
  resource.current = resourceKey === 'publicMorale'
    ? Math.max(-100, resource.current)
    : Math.max(0, resource.current);
  resource.current = Math.round(resource.current * 10) / 10;
}

/**
 * Apply a map of { resourceKey: delta } effects to state.
 * Used by the event resolution system.
 */
export function applyEffects(effects, state) {
  for (const [key, delta] of Object.entries(effects)) {
    if (state.resources[key] !== undefined) {
      addResource(key, delta, state);
    }
  }
}
