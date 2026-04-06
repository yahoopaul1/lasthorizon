/**
 * personnel.js
 * Creates, ages, retires, and manages individual personnel objects.
 *
 * Personnel schema:
 *   id              : number  — unique incrementing ID
 *   name            : string
 *   role            : 'scientist' | 'engineer' | 'agent' | 'politician'
 *   skillLevel      : 1–5
 *   specialization  : string  — drawn from role's specialization list
 *   age             : number  — current age in years
 *   yearBorn        : number  — in-game year of birth
 *   yearRetired     : number | null
 *   active          : boolean
 *   stress          : number  — 0–100, agents only; others always 0
 *   traits          : string[] — placeholder for future trait system
 */

const RETIREMENT_AGE = 70;
const RETIREMENT_VARIANCE = 5; // ±0 to +5 years of natural variation

// Canonical name pools and specialization lists per role.
// Kept here rather than importing JSON to keep personnel.js self-contained.
const NAME_POOL = {
  scientist:  ['Dr. Sarah Chen', 'Prof. James Okafor', 'Dr. Yuki Tanaka', 'Dr. Amara Singh',
               'Prof. Carlos Reyes', 'Dr. Leila Nazari', 'Prof. Dmitri Volkov', 'Dr. Mei-Ling Wu'],
  engineer:   ['Elena Vasquez', 'Marcus Webb', 'Priya Nair', 'Tom Bergmann',
               'Aiko Mori', 'Sam Oduya', 'Freya Lindqvist', 'Kofi Asante'],
  agent:      ['Viktor Slade', 'Maya Reeves', 'Dax Hollis', 'Rena Cortes',
               'Eli Marsh', 'Zara Ndaba', 'Cole Reinholt', 'Ines Moreau'],
  politician: ['Ambassador Liu', 'Senator Hayes', 'Minister Osei', 'Chancellor Bauer', 'Secretary Patel']
};

const SPECIALIZATIONS = {
  scientist:  ['Propulsion', 'Weapons', 'Biological Defense', 'AI & Computation', 'Field Resistance', 'Social Cohesion'],
  engineer:   ['Construction', 'Energy Systems', 'Fabrication', 'Communications', 'Structural'],
  agent:      ['Infiltration', 'Intelligence', 'Combat', 'Logistics', 'Counter-Intel'],
  politician: ['Diplomacy', 'Finance', 'Public Relations', 'Coalition Building']
};

// ─── Factory ──────────────────────────────────────────────────────────────────

/**
 * Create a new personnel object.
 * Any field in `overrides` replaces the default.
 */
export function createPerson(id, overrides = {}) {
  const role = overrides.role || 'scientist';
  const age  = overrides.age  || (Math.floor(Math.random() * 20) + 28); // 28–48

  return {
    id,
    name:           overrides.name           || randomFrom(NAME_POOL[role]),
    role,
    skillLevel:     overrides.skillLevel     || (Math.floor(Math.random() * 3) + 1), // 1–3 for new recruits
    specialization: overrides.specialization || randomFrom(SPECIALIZATIONS[role]),
    age,
    yearBorn:       overrides.yearBorn       || (2031 - age),
    yearRetired:    null,
    active:         true,
    stress:         0,
    traits:         overrides.traits         || []
  };
}

// ─── Fixed starting roster ────────────────────────────────────────────────────

/**
 * Returns the five founding HORIZON personnel.
 * IDs 1–5 are reserved; gamestate.personnel.nextId starts at 6.
 */
export function createStartingPersonnel() {
  return [
    createPerson(1, { name: 'Dr. Sarah Chen',    role: 'scientist',  skillLevel: 3, specialization: 'Field Resistance', age: 42 }),
    createPerson(2, { name: 'Prof. James Okafor', role: 'scientist',  skillLevel: 2, specialization: 'Propulsion',       age: 38 }),
    createPerson(3, { name: 'Dr. Yuki Tanaka',   role: 'scientist',  skillLevel: 2, specialization: 'Weapons',          age: 35 }),
    createPerson(4, { name: 'Elena Vasquez',      role: 'engineer',   skillLevel: 2, specialization: 'Construction',     age: 31 }),
    createPerson(5, { name: 'Viktor Slade',       role: 'agent',      skillLevel: 1, specialization: 'Intelligence',     age: 29 })
  ];
}

// ─── Aging ────────────────────────────────────────────────────────────────────

/**
 * Age all active personnel by `years`.
 * Retire any who exceed RETIREMENT_AGE (with small random variance).
 * Mutates state.personnel.roster in place.
 * Returns array of retired personnel objects (may be empty).
 */
export function agePersonnel(years, state) {
  const retired = [];

  for (const person of state.personnel.roster) {
    if (!person.active) continue;

    person.age += years;

    const retireAt = RETIREMENT_AGE + Math.floor(Math.random() * RETIREMENT_VARIANCE);
    if (person.age >= retireAt) {
      person.active      = false;
      person.yearRetired = state.timeline.currentYear;
      retired.push(person);
    }
  }

  return retired;
}

// ─── Recruitment ──────────────────────────────────────────────────────────────

/**
 * Create and add a new person to the roster.
 * Increments state.personnel.nextId.
 * Returns the new personnel object.
 */
export function recruitPerson(role, state, overrides = {}) {
  const id = state.personnel.nextId++;
  const person = createPerson(id, { role, ...overrides });
  state.personnel.roster.push(person);
  return person;
}

// ─── Auto-recruitment ─────────────────────────────────────────────────────────

/**
 * Called every time advanceTime() runs.
 * If a Personnel Academy is built, generate one new recruit every N years,
 * where N decreases with academy level (Lv1=5yrs, Lv2=4yrs, Lv3=3yrs).
 * Academy level also raises the recruit's starting skill level.
 *
 * Returns an array of newly created personnel (may be empty).
 */
export function checkRecruitment(state) {
  const academy = state.facilities.built.find(f => f.type === 'personnel_academy');
  if (!academy) return [];

  const intervalYears = 6 - academy.level; // Lv1→5yrs, Lv2→4yrs, Lv3→3yrs

  const newRecruits = [];
  while (state.timeline.currentYear - state.personnel.lastRecruitYear >= intervalYears) {
    const role    = _pickNeededRole(state);
    const recruit = recruitPerson(role, state, {
      skillLevel: Math.min(academy.level, 3) // academy level sets starting skill
    });
    newRecruits.push(recruit);
    state.personnel.lastRecruitYear += intervalYears;
  }

  return newRecruits;
}

/**
 * Pick whichever role has the fewest active personnel.
 * Breaks ties in favour of scientists (most useful early game).
 */
function _pickNeededRole(state) {
  const roles  = ['scientist', 'engineer', 'agent', 'politician'];
  const active = state.personnel.roster.filter(p => p.active);
  const counts = Object.fromEntries(roles.map(r => [r, 0]));
  for (const p of active) {
    if (counts[p.role] !== undefined) counts[p.role]++;
  }
  return roles.reduce((least, r) => counts[r] < counts[least] ? r : least, 'scientist');
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/** Return all active personnel, optionally filtered by role. */
export function getActivePersonnel(state, role = null) {
  return state.personnel.roster.filter(
    p => p.active && (!role || p.role === role)
  );
}

/** Return a single person by ID, or null. */
export function getPersonById(id, state) {
  return state.personnel.roster.find(p => p.id === id) || null;
}

// ─── Utility ──────────────────────────────────────────────────────────────────

function randomFrom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
