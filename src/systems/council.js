/**
 * council.js
 * Business logic for Phase 6: Council Simulation.
 *
 * Responsibilities:
 *   - Build the runtime delegate array from static definitions + game history
 *   - Compute politician disposition bonuses
 *   - Resolve vote tallies and tiers
 *   - Apply vote results to game state
 *   - Record completed sessions
 *
 * No Phaser dependency — pure JS, imported by both CouncilSession.js and CommandView.js.
 */

import DELEGATES_DEF from '../data/delegates.json';
import { spendResource, addResource } from './resources.js';

// ─── Constants ────────────────────────────────────────────────────────────────

export const VOTE_TIERS = {
  unanimous: { label: 'UNANIMOUS SUPPORT',  color: '#52e07a', minVotes: 8 },
  majority:  { label: 'MAJORITY VOTE',      color: '#4ecdc4', minVotes: 5 },
  narrow:    { label: 'NARROW MARGIN',      color: '#f7c948', minVotes: 4 },
  fail:      { label: 'COALITION COLLAPSES', color: '#e05252', minVotes: 0 }
};

export const ACTION_COSTS = {
  LOBBY_COST:         150,  // funding
  BRIEF_COST:         30,   // intel
  FAVOUR_STRESS_COST: 20    // stress added to the politician
};

// ─── Event history lookup ─────────────────────────────────────────────────────

/**
 * Look up a resolved event by ID in the game history.
 * Returns { choiceId, succeeded } or null if the event has not yet fired.
 */
export function getResolvedEvent(eventId, state) {
  const entry = (state.events.history || []).find(h => h.id === eventId);
  if (!entry) return null;
  return { choiceId: entry.choiceId, succeeded: entry.success };
}

// ─── Politician bonus ──────────────────────────────────────────────────────────

/**
 * Calculate total disposition bonus points contributed by active politicians.
 *
 * Formula per politician p:
 *   - Assigned to council_hall  → floor(skillLevel / 2) + 1
 *   - Assigned to any other fac → floor(skillLevel / 2)
 *   - Unassigned                → 0
 *
 * Returns a map { delegateId → delta } showing how bonus points were
 * distributed (most hostile delegates receive the bonus first).
 *
 * @param {object[]} currentDelegates  — runtime delegate array (needs .disposition)
 * @param {object}   state
 * @returns {{ [delegateId: string]: number }}
 */
export function computePoliticianBonus(currentDelegates, state) {
  let totalBonus = 0;

  for (const person of state.personnel.roster) {
    if (!person.active || person.role !== 'politician') continue;

    const assignedFac = state.facilities.built.find(f =>
      (f.assignedPersonnel || []).includes(person.id)
    );

    let contribution = 0;
    if (assignedFac) {
      contribution = assignedFac.type === 'council_hall'
        ? Math.floor(person.skillLevel / 2) + 1
        : Math.floor(person.skillLevel / 2);
    }
    totalBonus += contribution;
  }

  if (totalBonus === 0) return {};

  // Sort delegates by disposition ascending (most hostile first)
  const sorted = [...currentDelegates]
    .map((d, i) => ({ id: d.delegateId, disposition: d.disposition, idx: i }))
    .sort((a, b) => a.disposition - b.disposition);

  const bonusMap = {};
  let remaining = totalBonus;
  let cycleIdx  = 0;

  while (remaining > 0) {
    const delegate = sorted[cycleIdx % sorted.length];
    bonusMap[delegate.id] = (bonusMap[delegate.id] || 0) + 1;
    cycleIdx++;
    remaining--;
    // Safety: stop cycling once every delegate is at max (+3) — shouldn't happen in practice
    if (cycleIdx > sorted.length * 10) break;
  }

  return bonusMap;
}

// ─── Session initialisation ───────────────────────────────────────────────────

/**
 * Build state.council.currentDelegates for the upcoming session.
 * Must be called before launching CouncilSession.
 *
 * Algorithm for each delegate:
 *   1. Start with baseDisposition
 *   2. Apply all event modifiers from resolved game history
 *   3. Clamp to [-3, +3]
 *   4. Apply politician bonuses (distributed across most hostile delegates)
 *   5. Re-clamp to [-3, +3]
 *   6. Select era-appropriate concern text
 *
 * @param {number} currentEra  — the era being entered (2, 3, or 4)
 * @param {object} state
 * @returns {object[]}  — the built currentDelegates array
 */
export function buildSessionDelegates(currentEra, state) {
  const eraKey = `era${currentEra}`;

  // First pass: apply base + event history modifiers
  const rawDelegates = DELEGATES_DEF.map(def => {
    let disposition = def.baseDisposition;

    for (const mod of (def.eventModifiers || [])) {
      const resolved = getResolvedEvent(mod.eventId, state);
      if (!resolved) continue;
      if (resolved.choiceId !== mod.choiceId) continue;
      const delta = resolved.succeeded ? mod.successDelta : mod.failDelta;
      disposition += delta;
    }

    disposition = Math.max(-3, Math.min(3, disposition));

    return {
      delegateId:      def.id,
      nation:          def.nation,
      flag:            def.flag,
      disposition,
      concern:         (def.concernPool || {})[eraKey] || 'No specific concerns raised this session.',
      concernResolved: false
    };
  });

  // Second pass: apply politician bonus across the raw dispositions
  const bonusMap = computePoliticianBonus(rawDelegates, state);
  for (const d of rawDelegates) {
    const bonus = bonusMap[d.delegateId] || 0;
    d.disposition = Math.max(-3, Math.min(3, d.disposition + bonus));
  }

  state.council.currentDelegates = rawDelegates;
  return rawDelegates;
}

// ─── Vote logic ───────────────────────────────────────────────────────────────

/**
 * Count delegates voting YES (disposition >= 0) and return a tier string.
 *
 * Thresholds:
 *   8     → 'unanimous'
 *   5–7   → 'majority'
 *   4     → 'narrow'
 *   0–3   → 'fail'
 *
 * @param {number} voteFor
 * @returns {'unanimous'|'majority'|'narrow'|'fail'}
 */
export function computeVoteTier(voteFor) {
  if (voteFor === 8)          return 'unanimous';
  if (voteFor >= 5)           return 'majority';
  if (voteFor === 4)          return 'narrow';
  return 'fail';
}

/**
 * Apply resource effects for the vote result to state.
 * Returns a human-readable summary of actual changes applied.
 *
 * Effects table:
 *   unanimous : +500 funding, +10 morale
 *   majority  : no change
 *   narrow    : -300 funding
 *   fail      : flags.gameOver = true, flags.councilFail = true
 *
 * @param {'unanimous'|'majority'|'narrow'|'fail'} tier
 * @param {object} state
 * @returns {string}  — one-line human-readable effect summary
 */
export function applyVoteResult(tier, state) {
  switch (tier) {
    case 'unanimous':
      addResource('funding',      500, state);
      addResource('publicMorale', 10,  state);
      return '+500 Funding  +10 Morale';
    case 'majority':
      return 'Coalition status quo maintained.';
    case 'narrow':
      spendResource('funding', 300, state);
      return '-300 Funding  (emergency budget penalty)';
    case 'fail':
      state.flags.gameOver    = true;
      state.flags.councilFail = true;
      state.flags.finalScore  = 0;
      return 'Coalition dissolved. HORIZON mandate revoked.';
    default:
      return '';
  }
}

// ─── Session recording ────────────────────────────────────────────────────────

/**
 * Append a completed session record to state.council.sessions[].
 *
 * @param {number}   era
 * @param {number}   voteFor
 * @param {string}   tier
 * @param {string[]} actionsLog  — human-readable action strings
 * @param {object}   state
 */
export function recordSession(era, voteFor, tier, actionsLog, state) {
  const snapshot = (state.council.currentDelegates || []).map(d => ({
    delegateId:  d.delegateId,
    nation:      d.nation,
    disposition: d.disposition,
    voted:       d.disposition >= 0
  }));

  state.council.sessions.push({
    era,
    year:       state.timeline.currentYear,
    delegates:  snapshot,
    voteFor,
    tier,
    actionsLog
  });
}
