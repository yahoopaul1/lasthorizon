/**
 * research.js
 * Manages the technology research tree for The Last Horizon.
 *
 * How research works:
 *   1. Player selects an available node and clicks RESEARCH.
 *   2. startResearch() validates the choice, deducts SP immediately, and
 *      marks the node as inProgress.
 *   3. The caller (CommandView) then calls advanceTime(yearCost) to let time
 *      pass while the research is being conducted.
 *   4. advanceTime() calls completeResearch() before returning, which applies
 *      one-time effects, accumulates permanent rate boosts into
 *      state.research.rateBoosts, and unlocks the next tier of nodes.
 *   5. recalculateRates() (called at the top of every advanceTime) reads
 *      state.research.rateBoosts so permanent bonuses are always reflected.
 *
 * State shape used:
 *   state.research.unlocked[]    — IDs the player may currently research
 *   state.research.completed[]   — IDs fully researched
 *   state.research.inProgress    — null | { nodeId, startYear }
 *   state.research.rateBoosts    — { resourceKey: totalDelta } accumulated boosts
 */

import TECH_TREE from '../data/tech-tree.json';

// ─── Data helpers ──────────────────────────────────────────────────────────────

/** All node definitions (raw JSON array). */
export const ALL_NODES = TECH_TREE;

/** Return the definition object for a node ID, or null. */
export function getNodeDef(nodeId) {
  return TECH_TREE.find(n => n.id === nodeId) || null;
}

// ─── State query helpers ───────────────────────────────────────────────────────

/** True if the node has been fully researched. */
export function isCompleted(nodeId, state) {
  return state.research.completed.includes(nodeId);
}

/** True if this node is currently being researched. */
export function isInProgress(nodeId, state) {
  return state.research.inProgress?.nodeId === nodeId;
}

/**
 * True if the node is unlocked and neither completed nor in-progress.
 * This means the player can click RESEARCH on it right now.
 */
export function isAvailable(nodeId, state) {
  return (
    state.research.unlocked.includes(nodeId) &&
    !isCompleted(nodeId, state) &&
    !isInProgress(nodeId, state)
  );
}

/** All nodes the player can currently start researching. */
export function getAvailableNodes(state) {
  return TECH_TREE.filter(n => isAvailable(n.id, state));
}

// ─── Actions ──────────────────────────────────────────────────────────────────

/**
 * Start researching a node.
 *   - Validates the node is available.
 *   - Deducts SP immediately from state.resources.sp.current.
 *   - Sets state.research.inProgress = { nodeId, startYear, completesAtYear }.
 *
 * `yearCost` must be provided by the caller (rolled via rollActionCost in
 * CommandView so research.js stays free of a timeline.js dependency).
 *
 * Returns { success: true, node } or { success: false, reason }.
 */
export function startResearch(nodeId, state, yearCost) {
  const node = getNodeDef(nodeId);
  if (!node) {
    return { success: false, reason: 'Unknown research node.' };
  }
  if (isCompleted(nodeId, state)) {
    return { success: false, reason: 'Already completed.' };
  }
  if (state.research.inProgress !== null) {
    return { success: false, reason: 'Research already in progress. Complete it first.' };
  }
  if (!state.research.unlocked.includes(nodeId)) {
    return { success: false, reason: 'Node is not yet unlocked.' };
  }
  if (state.resources.sp.current < node.spCost) {
    return {
      success: false,
      reason: `Insufficient SP. Need ${node.spCost}, have ${Math.floor(state.resources.sp.current)}.`
    };
  }

  // Deduct SP
  state.resources.sp.current = Math.round(
    (state.resources.sp.current - node.spCost) * 10
  ) / 10;

  // Mark in progress — completesAtYear drives the completion check in advanceTime()
  const cost = (typeof yearCost === 'number' && yearCost > 0) ? yearCost : 10;
  state.research.inProgress = {
    nodeId,
    startYear:      state.timeline.currentYear,
    completesAtYear: state.timeline.currentYear + cost
  };

  return { success: true, node };
}

/**
 * Complete the in-progress research.
 * Called by timeline.js (advanceTime) after the clock has advanced.
 *
 *   - Applies one-time resource effects.
 *   - Accumulates permanent rate boosts into state.research.rateBoosts.
 *   - Unlocks next nodes whose prerequisites are now all met.
 *   - Clears state.research.inProgress.
 *
 * Returns the completed node definition, or null if nothing was in progress.
 */
export function completeResearch(state) {
  if (!state.research.inProgress) return null;

  const { nodeId } = state.research.inProgress;
  const node = getNodeDef(nodeId);
  if (!node) {
    state.research.inProgress = null;
    return null;
  }

  // Mark complete
  state.research.completed.push(nodeId);
  state.research.inProgress = null;

  // One-time resource effects
  for (const [key, delta] of Object.entries(node.effects)) {
    const resource = state.resources[key];
    if (!resource) continue;
    resource.current += delta;
    if (resource.max !== null) resource.current = Math.min(resource.current, resource.max);
    resource.current = Math.max(0, resource.current);
    resource.current = Math.round(resource.current * 10) / 10;
  }

  // Permanent rate boosts — stored so recalculateRates can include them every tick
  if (!state.research.rateBoosts) state.research.rateBoosts = {};
  for (const [key, delta] of Object.entries(node.rateEffects)) {
    state.research.rateBoosts[key] = (state.research.rateBoosts[key] || 0) + delta;
    // Round to avoid floating-point drift
    state.research.rateBoosts[key] = Math.round(state.research.rateBoosts[key] * 100) / 100;
  }

  // Unlock next tier: add children to unlocked[] only if ALL their prerequisites are met
  for (const childId of node.unlocks) {
    const childNode = getNodeDef(childId);
    if (!childNode) continue;
    const allPrereqsMet = childNode.requires.every(reqId =>
      state.research.completed.includes(reqId)
    );
    if (allPrereqsMet && !state.research.unlocked.includes(childId)) {
      state.research.unlocked.push(childId);
    }
  }

  return node;
}

/**
 * Cancel in-progress research. SP is NOT refunded.
 */
export function cancelResearch(state) {
  state.research.inProgress = null;
}
