/**
 * What was typed into a field and the node has not taken, so that a refused save leaves it where it was typed.
 */
export function createHeldFields() {
  const held = new Map();
  return {
    value: (key, saved) => held.get(key) ?? saved,
    hold: (key, typed) => {
      held.set(key, typed);
    },
    release: (key) => {
      held.delete(key);
    },
  };
}
