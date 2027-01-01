/** The switch of the Pi Durable pilot, apart from the pilot itself so that reading it loads nothing experimental. */
export const DURABLE_PILOT_VARIABLE = "CC_DURABLE_PILOT";

export function durablePilotEnabled(env: NodeJS.ProcessEnv): boolean {
  return env[DURABLE_PILOT_VARIABLE] === "faux";
}
