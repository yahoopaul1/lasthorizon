const SAVE_KEY = 'tlh_save_v1';

/**
 * Serialize full game state to localStorage.
 * Returns true on success, false on failure (e.g. storage quota exceeded).
 */
export function saveGame(state) {
  try {
    const payload = {
      ...state,
      meta: {
        ...state.meta,
        saveDate: new Date().toISOString()
      }
    };
    localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    console.error('[Storage] Save failed:', e);
    return false;
  }
}

/**
 * Deserialize game state from localStorage.
 * Returns the parsed state object, or null if no save exists or parsing fails.
 */
export function loadGame() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    console.error('[Storage] Load failed:', e);
    return null;
  }
}

/** Remove the save from localStorage. */
export function deleteSave() {
  localStorage.removeItem(SAVE_KEY);
}

/** Returns true if a save slot exists. */
export function hasSave() {
  return localStorage.getItem(SAVE_KEY) !== null;
}
