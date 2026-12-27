// Each change and its inverse travel in one revision-checked state write.
export function change(state, action) {
  const classes = state.classes ?? [];
  if (action.kind === "undo") {
    if (!Array.isArray(state.previous)) return { problem: "unavailable" };
    return { patch: { classes: state.previous, previous: null } };
  }
  const next = classes.slice();
  if (action.kind === "add") {
    if (typeof action.name !== "string") return { problem: "invalidName" };
    const name = action.name.trim().normalize("NFC");
    if (!name || name.length > 56 || Array.from(name).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
      return { problem: "invalidName" };
    }
    if (classes.some((row) => row.name.toLowerCase() === name.toLowerCase())) return { problem: "duplicate" };
    if (classes.length >= 30) return { problem: "limit" };
    const { capacity, booked } = action;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 9999) return { problem: "invalidCapacity" };
    if (!Number.isInteger(booked) || booked < 0 || booked > capacity) return { problem: "invalidBooked" };
    next.push({ name, capacity, booked });
  } else {
    // A spoken request addresses a name, never the first row or a guessed match.
    const index = classes.findIndex((row) => row.name === action.name);
    if (index < 0 || classes.some((row, i) => i !== index && row.name === action.name)) return { problem: "unavailable" };
    if (action.kind === "remove") next.splice(index, 1);
    else {
      if (action.kind !== "plus" && action.kind !== "minus") return { problem: "unavailable" };
      const row = classes[index];
      const booked = row.booked + (action.kind === "plus" ? 1 : -1);
      if (booked < 0 || booked > row.capacity) return { problem: "invalidBooked" };
      next[index] = { ...row, booked };
    }
  }
  return { patch: { classes: next, previous: classes } };
}

export function totals(classes) {
  let capacity = 0;
  let booked = 0;
  for (const row of classes) {
    capacity += row.capacity;
    booked += row.booked;
  }
  return { capacity, booked, remaining: capacity - booked };
}
