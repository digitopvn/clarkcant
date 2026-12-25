/**
 * What was typed into a field and the node has not taken, so that a refused save leaves it where it was typed.
 * It stands only over the value it was refused against: once something else sets the field, that value is shown.
 */
export function createHeldFields() {
  const held = new Map();
  const latest = new Map();
  return {
    value: (key, saved) => {
      const entry = held.get(key);
      if (entry === undefined) return saved;
      if (entry.over === saved) return entry.typed;
      held.delete(key);
      return saved;
    },
    /** Call as a change is typed. Call what it returns with the saved value if that save is refused. */
    typed: (key, text) => {
      const turn = {};
      held.delete(key);
      latest.set(key, turn);
      return (over) => {
        if (latest.get(key) === turn) held.set(key, { typed: text, over });
      };
    },
    clear: () => {
      held.clear();
      latest.clear();
    },
  };
}
