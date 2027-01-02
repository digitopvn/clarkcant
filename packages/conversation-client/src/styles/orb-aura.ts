/**
 * What is drawn around the Orb: an ambient glow, and one decoration per state. None of it changes the Orb itself.
 *
 * The box given to the aura is the sphere itself: the stage draws the shader's canvas larger than that box, so that the
 * sphere fills it and the light around it is never cut off. Every size inside is a share of the sphere, so a small Orb
 * and a large one carry the same figure, and what is drawn behind stands clear of the glass.
 */
export const ORB_AURA_CSS = `
@layer panels {
.cc-orb-aura { position: relative; display: inline-flex; flex: none; isolation: isolate; }
.cc-orb-aura-orb { display: flex; }
.cc-orb-aura-field { position: absolute; inset: 0; pointer-events: none; }
.cc-orb-aura-field[data-orb-aura-layer="behind"] { z-index: -1; }
.cc-orb-aura-field[data-orb-aura-layer="front"] { z-index: 1; }

.cc-orb-aura-glow {
  position: absolute; inset: -46%; border-radius: 50%; opacity: 0.85;
  background: radial-gradient(circle, color-mix(in srgb, var(--cc-accent) 30%, transparent), color-mix(in srgb, var(--cc-accent) 9%, transparent) 40%, transparent 66%);
  /* A few steps a second rather than every frame: a glow this soft reads the same, and a machine that composites on
     its CPU is not asked to blend the whole of it again each time, which cost the Orb frames. */
  animation: cc-orb-aura-breathe 7s steps(7) infinite;
}
[data-cc-theme="light"] .cc-orb-aura-glow { opacity: 0.5; }

/* Listening. At rest the three rings stand apart, so the state still reads without their travel. */
.cc-orb-aura-ripple {
  position: absolute; inset: -12%; box-sizing: border-box; border-radius: 50%;
  border: 1.5px solid var(--cc-accent); opacity: 0.4;
  animation: cc-orb-aura-ripple 2.6s ease-out infinite;
}
.cc-orb-aura-ripple[data-orb-aura-ring="1"] { transform: scale(1.14); opacity: 0.24; animation-delay: -0.87s; }
.cc-orb-aura-ripple[data-orb-aura-ring="2"] { transform: scale(1.28); opacity: 0.12; animation-delay: -1.73s; }

/* Working: one orbit for each piece of work, on three radii. */
.cc-orb-aura-orbit {
  position: absolute; inset: -16%; box-sizing: border-box; border-radius: 50%;
  border: 1px dashed color-mix(in srgb, var(--cc-text) 16%, transparent);
  animation: cc-orb-aura-orbit 5s linear infinite;
}
.cc-orb-aura-orbit[data-orb-aura-tier="1"] { inset: -30%; opacity: 0.8; animation-duration: 9s; }
.cc-orb-aura-orbit[data-orb-aura-tier="2"] { inset: -44%; opacity: 0.65; animation-duration: 13s; }
.cc-orb-aura-satellite {
  position: absolute; top: 0; left: 50%; width: clamp(3px, 6%, 9px); aspect-ratio: 1; border-radius: 50%;
  transform: translate(-50%, -50%);
}

/* Speaking: a ring of bars, each standing on a circle just outside the glass. */
.cc-orb-aura-spoke { position: absolute; inset: 0; }
.cc-orb-aura-bar {
  position: absolute; bottom: 109%; left: calc(50% - min(1.5px, 1.2%)); width: min(3px, 2.4%); border-radius: 3px; transform-origin: bottom;
  animation: cc-orb-aura-eq 0.9s ease-in-out infinite alternate;
}

/* Muted: the colour drains out, and a struck microphone says why. */
.cc-orb-aura[data-orb-aura="muted"] > .cc-orb-aura-orb { filter: saturate(0.2) brightness(0.8); }
.cc-orb-aura[data-orb-aura="muted"] .cc-orb-aura-glow { opacity: 0.15; animation: none; }
/* A quarter of the glass, and never too small to read: on a small Orb it then hangs past the edge rather than cover it. */
.cc-orb-aura-badge {
  position: absolute; right: calc(27% - max(25%, 14px)); bottom: calc(27% - max(25%, 14px)); width: max(25%, 14px); aspect-ratio: 1; box-sizing: border-box;
  display: grid; place-items: center; border-radius: 50%;
  background: var(--cc-elevated); border: 1px solid var(--cc-border); color: var(--cc-text);
}
.cc-orb-aura-badge svg { width: 58%; height: 58%; }

/* Off: a still, grey ball, and a broken ring around it. */
.cc-orb-aura[data-orb-aura="off"] > .cc-orb-aura-orb { filter: saturate(0) brightness(0.7); }
.cc-orb-aura-veil {
  position: absolute; inset: 0; border-radius: 50%;
  background:
    radial-gradient(ellipse 22% 9% at 37% 23%, rgb(255 255 255 / 40%), transparent),
    radial-gradient(circle at 40% 35%, #4a4d5a, #1c1e26 70%);
  box-shadow: inset 0 0 0 1.5px rgb(190 194 210 / 30%), inset -3px -5px 12px rgb(190 194 210 / 16%);
}
.cc-orb-aura-gap {
  position: absolute; inset: -8%; box-sizing: border-box; border-radius: 50%;
  border: 1.5px dashed color-mix(in srgb, var(--cc-text) 22%, transparent);
}

@keyframes cc-orb-aura-breathe { 50% { transform: scale(1.07); } }
@keyframes cc-orb-aura-ripple { from { transform: scale(0.9); opacity: 0.6; } to { transform: scale(1.5); opacity: 0; } }
@keyframes cc-orb-aura-orbit { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes cc-orb-aura-eq { from { transform: scaleY(0.3); } to { transform: scaleY(1); } }
}
`;
