/**
 * Glass orb shader.
 *
 * A deep dark glass sphere, the same on every page: two spectral ribbons that turn slowly inside it, a faint core, a
 * glint where the shell catches the light, light pooled at its base and a violet rim.
 *
 * The orb began as an independent GLSL implementation of the appearance of the editor at
 * https://github.com/LerSent001/orb (MIT), which renders a similar idea in WebGPU/WGSL: a glass shell, a lens-shaped
 * spectral band with a blown-out core, a rim and an outer glow. That look is kept, unchanged, as the classic style.
 *
 * Written for GLSL ES 1.00 on purpose. WebGL1 is available everywhere a browser is, while the
 * reference's WebGPU is not, and nothing here needs a feature WebGL2 adds. An interface that
 * renders for most of its users beats one that renders and looks better for some.
 *
 * The colours are uniforms rather than literals so a preset or a theme can colour the orb without
 * editing the shader.
 *
 * The interior has four styles, chosen by `u_style` (see `ORB_STYLES`): the two ribbons, which are the signature orb;
 * the classic equatorial band; mother-of-pearl contour layers; and plasma filaments reaching from a lit core to the
 * glass. The last two take their idea from the orb catalogue at shadercn.run ("mother-of-pearl contour bands",
 * "plasma globe") and none of its code: that catalogue publishes no licence, so both are written here from the
 * description alone. Ribbons, pearl and plasma share one shell - body, glint, base light, rim, glow, pointer response
 * and alpha - so a style changes what is inside the glass and never what the orb is. The classic style keeps the shell
 * it shipped with, so choosing it draws the earlier orb exactly.
 */

import { ORB_BASE_PALETTE } from "@clarkcant/design-tokens";

export const ORB_VERTEX_SHADER = `
attribute vec2 a_position;
varying vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const ORB_FRAGMENT_SHADER = `
precision highp float;

uniform vec2  u_resolution;
uniform float u_time;
uniform float u_radius;
uniform float u_exposure;
uniform float u_chromatic;
uniform float u_glow;
uniform float u_sheen;
// Which interior to draw: 0 the two ribbons, 1 the classic band, 2 nacre contours, 3 plasma filaments. A whole number
// sent as a float, compared with a half-step margin so no rounding can land between two styles.
uniform float u_style;

  /**
   * Where the pointer is, how close it is, and how much the shell is still ringing from it.
   *
   * u_wobble is signed: it alternates as the spring rings, so the shell squashes and then stretches
   * rather than only ever squashing. These three are what make the orb answer to a mouse rather than
   * merely animate near it.
   */
  uniform vec2  u_pointer;
  uniform float u_pointerStrength;
  uniform float u_wobble;

uniform vec3  u_canvas;
uniform vec3  u_glowColor;
uniform vec3  u_highlight;
uniform vec3  u_shellInner;
uniform vec3  u_shellMid;
uniform vec3  u_shellEdge;
uniform vec3  u_sheenColor;
uniform vec3  u_colorA;
uniform vec3  u_colorB;
uniform vec3  u_colorC;
uniform vec3  u_colorD;

varying vec2 v_uv;

/**
 * The band's colour as a function of horizontal position.
 *
 * Sampled as a function rather than interpolated across vertices, because the dispersion below
 * needs it at three slightly different positions to separate the channels.
 */
vec3 spectrum(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(u_colorB, u_highlight, smoothstep(0.00, 0.28, t));
  c = mix(c, u_colorA, smoothstep(0.28, 0.52, t));
  c = mix(c, u_colorC, smoothstep(0.52, 0.76, t));
  return mix(c, u_colorD, smoothstep(0.76, 1.00, t));
}

/**
 * The classic interior: a lens-shaped spectral band across the equator.
 *
 * nx is the horizontal position as a share of the radius and lens the band's vertical allowance at
 * that position; both are also used by the glass body, so they are computed once by the caller.
 */
vec3 bandInterior(vec2 p, float nx, float lens, float touch) {
  // A slow drift, so the band breathes instead of sitting still. Two frequencies keep it from
  // looking like a single sine, and the lens weighting concentrates the movement towards the
  // middle: the band is anchored where it meets the glass and moves most where it is widest.
  float sway = pow(lens, 1.30);
  float drift = sin(nx * 3.2 + u_time * 1.15) * 0.045 * sway
              + sin(nx * 6.1 - u_time * 0.70) * 0.016 * sway;
  // The band is dragged towards the pointer's height, most strongly right under it: this is the
  // refraction a real bubble shows, where the thing behind it appears to bend towards the touch.
  // Capped, because an uncapped pull would fold the band onto itself and read as a glitch.
  float pull = clamp(u_pointer.y - p.y, -0.16, 0.16) * 0.9 * touch * u_pointerStrength;
  float y = p.y - drift - pull;

  // Two vertical profiles: a broad halo that lights the glass around the band, and a thin core
  // that is the bright line itself. The exponents matter more than the amplitudes — a low power
  // keeps the band the same thickness across the whole width, which reads as a stripe, while a
  // higher one tapers it towards the ends and reads as a lens. The exponents are kept just under
  // the exponent on the lens itself so the band is thickest in the middle.
  float haloH = 0.270 * pow(lens, 1.40);
  float coreH = 0.056 * pow(lens, 1.90);
  // Gated by the lens itself, fading out well before the silhouette. Without the gate the profiles
  // are evaluated with a vanishing denominator where the lens closes, so the gaussian is taken at
  // zero over a near-zero width and returns one — a bright hairline running off the equator. The
  // band also has to be gone by the edge rather than pinched at it: a coloured sliver sitting hard
  // against the silhouette reads as a stripe painted across the ball, not as light inside glass.
  float gate = step(abs(nx), 1.0) * smoothstep(0.30, 0.78, lens);
  float halo = exp(-pow(y / max(haloH, 1e-4), 2.0)) * gate;
  float core = exp(-pow(y / max(coreH, 1e-4), 2.0)) * gate;

  // Horizontal position along the band, and the per-channel separation that gives the edges their
  // colour fringing.
  float t = nx * 0.5 + 0.5;
  float disp = 0.055 * u_chromatic;
  vec3 band = vec3(spectrum(t + disp).r, spectrum(t).g, spectrum(t - disp).b);

  return band * halo * 0.42
       + band * core * 0.32
       // Raised to a high power so the centre concentrates into a line rather than washing the
       // whole ball out.
       + u_highlight * pow(core, 2.6) * 0.55;
}

/**
 * A smooth scalar field over the disc that folds slowly: three waves, each bent by another, so the
 * contours drawn from it curl rather than run in straight stripes.
 */
float nacreField(vec2 q) {
  float t = u_time * 0.35;
  float v = sin(q.x * 3.1 + t + sin(q.y * 2.3 - t * 0.7));
  v += 0.60 * sin(q.y * 4.3 - t * 0.8 + sin(q.x * 3.7 + t * 0.5));
  v += 0.35 * sin((q.x + q.y) * 6.1 + t * 1.3);
  return v;
}

/** One contour layer's colour at a level of the field. */
vec3 nacreLayer(float level) {
  float layer = floor(level);
  float within = level - layer;
  // Each layer its own hue: a fixed stride through the spectrum, so neighbours never share one.
  vec3 hue = spectrum(fract(layer * 0.382 + 0.15));
  // A thin bright seam where one layer meets the next, which is what reads as nacre rather than as
  // a map of coloured regions.
  float seam = 1.0 - smoothstep(0.0, 0.09, min(within, 1.0 - within));
  return hue * (0.34 + 0.30 * within) + u_highlight * seam * 0.30;
}

/** Mother-of-pearl: contour layers of a folding field, wrapped over the sphere. */
vec3 pearlInterior(vec2 p, float R, float touch) {
  vec2 q = p / R;
  // The sphere's facing: 1 at the centre, 0 at the silhouette. Adding it to the level is what wraps
  // the contours around the ball instead of printing them flat across it.
  float facing = sqrt(max(0.0, 1.0 - dot(q, q)));
  // The pointer draws the contours towards itself, the way a lens bends what is behind it.
  q += (u_pointer / max(R, 1e-4) - q) * touch * 0.18 * u_pointerStrength;
  float level = nacreField(q) * 1.6 + facing * 1.4;
  // The same dispersion control as the band, so "chromatic fringe" means one thing in every style.
  float disp = 0.12 * u_chromatic;
  vec3 layers = vec3(nacreLayer(level + disp).r, nacreLayer(level).g, nacreLayer(level - disp).b);
  // Brightest where the surface faces the viewer, falling off towards the rim.
  return layers * (0.30 + 0.70 * facing);
}

/** The unsigned angle between two directions, in radians, wrapped to the short way round. */
float angleGap(float a, float b) {
  return abs(mod(a - b + 3.14159265, 6.28318531) - 3.14159265);
}

/** A plasma globe: filaments crawling from a lit core out to the glass, and one reaching for the pointer. */
vec3 plasmaInterior(vec2 p, float R) {
  vec2 q = p / R;
  float rad = length(q);
  // atan of the origin is undefined in GLSL and some drivers return NaN for it, which a later
  // multiplication by zero does not remove; both angles are therefore only taken away from zero.
  float ang = rad > 1e-4 ? atan(q.y, q.x) : 0.0;
  float t = u_time;
  // Filaments start clear of the core and reach the glass, where a real globe's discharge ends.
  float reach = smoothstep(0.06, 0.24, rad) * (1.0 - smoothstep(0.93, 1.0, rad));
  vec3 col = vec3(0.0);

  // A constant bound, as GLSL ES 1.00 requires of a loop.
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    // Six directions around the ball, each swinging slowly about its own place.
    float base = fi * 1.0471976 + sin(t * 0.45 + fi * 1.7) * 0.55;
    // The filament wanders as it travels out, more the further it has gone.
    float bend = sin(rad * 7.0 - t * 2.4 + fi * 2.3) * 0.28 * rad
               + sin(rad * 13.0 + t * 1.6 + fi) * 0.06 * rad;
    float gap = angleGap(ang, base + bend) * rad;
    float width = 0.018 + 0.030 * rad;
    // A gentle shimmer, well under what reads as flashing even at the fastest animation rate.
    float shimmer = 0.8 + 0.2 * sin(t * 5.0 + fi * 2.1);
    float strand = exp(-(gap * gap) / (width * width)) * shimmer * reach;
    col += spectrum(fract(fi * 0.23 + 0.1)) * strand * 0.55 + u_highlight * pow(strand, 3.0) * 0.35;
  }

  // The discharge a plasma globe sends to a finger on its glass, drawn only while the pointer is near.
  float towards = length(u_pointer) > 1e-4 ? atan(u_pointer.y, u_pointer.x) : 0.0;
  float gapP = angleGap(ang, towards + sin(rad * 9.0 - t * 3.0) * 0.12 * rad) * rad;
  float strandP = exp(-(gapP * gapP) / 0.0016) * reach * u_pointerStrength;
  col += (u_highlight * 0.6 + u_glowColor * 0.5) * strandP;

  // The lit core the filaments leave from.
  col += u_highlight * exp(-rad * 9.0) * 0.9 + u_shellEdge * exp(-rad * 3.0) * 0.22;
  return col;
}

/** The classic look, shell and band as they first shipped. The body follows the page, unlike the deep glass below. */
vec3 classicGlass(vec2 p, float r, float R_local, float inside, float touch, float surfaceLight) {
  float R = u_radius;
  // A lens: widest at the equator, tapering to nothing at the left and right of the silhouette.
  // The band's taper follows it, which is what keeps the band from being clipped by the sphere
  // edge, and the glass body uses it for its equatorial tint.
  float nx = p.x / R;
  float lens = sqrt(max(0.0, 1.0 - nx * nx));

  // The glass body stays dark: barely above the surface it sits on, picking up the shell's violet
  // only near the equator. A lighter ball loses the glass and reads as a marble.
  vec3 body = u_canvas + u_shellEdge * (0.020 + 0.090 * lens);

  // On a light surface the body cannot be the page. The interior is light added to the glass, and
  // light added to a near-white page can only clip to white, so every style became the same blank
  // disc. The ball keeps its own deep glass there instead - the same dark sphere the dark theme
  // shows, tinted a little more by the shell so it reads as coloured glass rather than a grey hole
  // (the shell colour is squared for that tint, which deepens its hue instead of greying it) - and
  // towards the silhouette it takes on the page and the shell's colour, the way a glass ball's edge
  // reflects the bright room around it. That edge is what seats the sphere on the page instead of
  // cutting a dark hole in it.
  float fresnel = pow(clamp(r / R, 0.0, 1.0), 6.0);
  vec3 deepGlass = vec3(0.018, 0.020, 0.045) + u_shellEdge * u_shellEdge * (0.050 + 0.110 * lens);
  deepGlass = mix(deepGlass, mix(u_canvas, u_shellEdge, 0.45), fresnel * 0.60);
  body = mix(body, deepGlass, surfaceLight);

  // A soft brightening just inside the silhouette, kept low: the edge should read as glass, not
  // as a neon tube. It brightens where the pointer is, which is the rim of the bubble catching the
  // light at the point it is being touched.
  float rim = smoothstep(R_local * 0.88, R_local, r) * inside;
  vec3 rimTint = mix(u_shellMid, u_shellEdge, 0.35) * rim * (0.14 + 0.55 * touch * u_pointerStrength);

  // A sheen where the shell catches the light, biased to the upper left as the reference does.
  float sheen = pow(max(0.0, 1.0 - length(p - vec2(-R * 0.42, R * 0.52)) / (R * 0.95)), 3.0);
  vec3 sheenTint = u_sheenColor * sheen * inside * u_sheen * 0.30;

  return body + bandInterior(p, nx, lens, touch) * inside * (u_exposure * 0.5) + rimTint + sheenTint;
}

/** Light laid over the glass the way light adds: brighter, never past white. */
vec3 screenLight(vec3 under, vec3 light) {
  return 1.0 - (1.0 - under) * (1.0 - clamp(light, 0.0, 1.0));
}

/** A point in a frame turned anticlockwise by the angle whose cosine and sine are given. */
vec2 tilt(vec2 q, float c, float s) {
  return vec2(c * q.x + s * q.y, c * q.y - s * q.x);
}

/** The four interior colours round a circle, clockwise from the top: A, B, D, C and back to A. */
vec3 conic(float turn) {
  float t = fract(turn) * 4.0;
  vec3 c = mix(u_colorA, u_colorB, clamp(t, 0.0, 1.0));
  c = mix(c, u_colorD, clamp(t - 1.0, 0.0, 1.0));
  c = mix(c, u_colorC, clamp(t - 2.0, 0.0, 1.0));
  return mix(c, u_colorA, clamp(t - 3.0, 0.0, 1.0));
}

/** The turning colours at a point, with the chromatic fringe spread along the turn. */
vec3 turningLight(vec2 at, float spin) {
  // atan of the origin is undefined, as in the plasma below.
  float angle = dot(at, at) > 1e-6 ? atan(at.x, at.y) : 0.0;
  float turn = angle / 6.28318531 - spin;
  float disp = 0.06 * u_chromatic;
  vec3 ring = vec3(conic(turn + disp).r, conic(turn).g, conic(turn - disp).b);
  // The colours meet at the middle, where a hard seam would show: there they are their own average.
  vec3 middle = 0.25 * (u_colorA + u_colorB + u_colorC + u_colorD);
  return mix(middle, ring, smoothstep(0.02, 0.45, length(at)));
}

/**
 * The signature interior: a broad tilted ribbon, a thin one under it and a faint core. q is in sphere radii.
 *
 * The colours turn inside the ribbons (once in twelve seconds, and the other way in eight, at the shipped rate)
 * while the ribbons themselves only sway.
 */
vec3 ribbonInterior(vec3 col, vec2 q, float touch, float gain) {
  // The ribbons bend towards the pointer, as the classic band does.
  float pull = clamp(u_pointer.y / u_radius - q.y, -0.22, 0.22) * 0.9 * touch * u_pointerStrength;
  vec2 bent = vec2(q.x, q.y - pull);

  // A pale palette would fill the ribbons with plain white, and a raised exposure would do the same to any palette:
  // both are held back, so the colours stay readable as colours inside dark glass.
  float pale = dot(u_colorA + u_colorB + u_colorC + u_colorD, vec3(0.2126, 0.7152, 0.0722)) * 0.25;
  gain = (min(gain, 1.0) + 0.1 * max(gain - 1.0, 0.0)) * (1.0 - 0.38 * smoothstep(0.73, 0.90, pale));

  // Twenty degrees, rising to the right.
  vec2 a = tilt(bent, 0.93969, 0.34202);
  a.y -= sin(a.x * 2.6 + u_time * 0.9) * 0.028;
  float fadeA = 1.0 - smoothstep(0.20, 0.80, length(a / vec2(1.48, 0.40)));
  col = screenLight(col, turningLight(a, u_time / 14.76) * fadeA * gain);

  // Four degrees, below the middle.
  vec2 b = tilt(bent, 0.99756, 0.06976);
  b.y -= sin(b.x * 3.1 - u_time * 0.7) * 0.016;
  float fadeB = 1.0 - smoothstep(0.20, 0.75, length((b - vec2(0.0, -0.28)) / vec2(1.32, 0.18)));
  col = screenLight(col, turningLight(b, -u_time / 9.84) * fadeB * 0.70 * gain);

  // The core breathes once in four and a half seconds: a little wider as it dims.
  float breathe = 0.5 - 0.5 * cos(u_time * 1.13522);
  float d = length(q - vec2(0.0, -0.02)) / (1.0 + 0.07 * breathe);
  float gold = 1.0 - smoothstep(0.07, 0.27, d);
  float white = 1.0 - smoothstep(0.02, 0.17, d);
  return screenLight(col, mix(u_colorA, u_highlight, white) * gold * (0.45 + 0.4 * white) * (1.0 - 0.3 * breathe) * gain);
}

/**
 * The signature shell: deep dark glass, the same on every page, holding the chosen interior.
 *
 * The body is tinted by the shell colour (squared, which deepens its hue instead of greying it), so a preset or a
 * theme colours the glass without ever making it pale.
 */
vec3 deepShell(vec2 p, float r, float R_local, float inside, float touch) {
  vec2 q = p / u_radius;
  vec3 tint = u_shellEdge * u_shellEdge;
  float d = length(q - vec2(-0.08, 0.2)) / 1.614;
  vec3 col = mix(
    tint * vec3(0.21, 0.20, 0.30) + vec3(0.012, 0.012, 0.030),
    tint * vec3(0.07, 0.07, 0.12) + vec3(0.012, 0.014, 0.030),
    clamp(d / 0.52, 0.0, 1.0)
  );
  col = mix(col, vec3(0.012, 0.016, 0.035), clamp((d - 0.52) / 0.40, 0.0, 1.0));
  // Cool light caught inside the lower right edge, and a faint one from above.
  col = mix(col, u_shellMid, 0.28 * smoothstep(-0.11, 0.11, length(q - vec2(-0.054, 0.089)) - 1.0));
  col = mix(col, u_highlight, 0.06 * smoothstep(-0.25, 0.25, length(q - vec2(0.0, -0.214)) - 1.0));

  float gain = u_exposure * 0.5;
  if (u_style > 2.5) {
    col += plasmaInterior(p, u_radius) * inside * gain;
  } else if (u_style > 1.5) {
    col += pearlInterior(p, u_radius, touch) * inside * gain;
  } else {
    col = ribbonInterior(col, q, touch, gain);
  }

  // The light the glass gathers at its base, cyan at the very bottom and violet above it.
  float cd = length((q - vec2(0.0, -0.94)) / vec2(1.02, 1.10));
  float caustic = cd < 0.45 ? mix(0.55, 0.25, cd / 0.45) : 0.25 * (1.0 - clamp((cd - 0.45) / 0.27, 0.0, 1.0));
  caustic *= 1.0 - smoothstep(0.75, 1.20, length((q - vec2(0.0, -0.55)) / vec2(0.72, 0.39)));
  col = screenLight(col, mix(u_colorB, u_colorD, clamp(cd / 0.45, 0.0, 1.0)) * caustic);

  // The glint: a broad soft reflection in the upper part, and one bright spot in it.
  float shine = clamp(u_sheen / 0.28, 0.0, 1.6);
  vec2 g = tilt(q - vec2(-0.06, 0.52), 0.92718, 0.37461);
  float soft = max(0.0, 1.0 - length((g - vec2(-0.062, 0.0)) / vec2(0.66, 0.35)));
  col = mix(col, u_sheenColor, min(1.0, 0.32 * soft * shine));
  float spot = max(0.0, 1.0 - length((g - vec2(-0.17, 0.0)) / vec2(0.087, 0.029)));
  col = mix(col, u_highlight, min(1.0, 0.85 * spot * shine));

  // The rim: a fine line on a soft inner glow, brightening where the pointer touches. Never thinner than about a
  // pixel, so the small orb in the header keeps its edge.
  float depth = (R_local - r) / u_radius;
  float pixel = 2.0 / (u_resolution.y * u_radius);
  float width = max(0.027, 1.2 * pixel);
  float line = 1.0 - smoothstep(width - pixel, width + pixel, depth);
  float inner = 1.0 - smoothstep(0.0, 0.40, depth);
  float rimAmount = 0.40 * line + 0.22 * inner * inner + 0.45 * touch * u_pointerStrength * inner;
  return mix(col, u_shellEdge, clamp(rimAmount, 0.0, 1.0));
}

void main() {
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  // y spans -1..1 with the origin at the centre, and x is stretched to match the real aspect so
  // the ball stays round whatever shape the canvas is.
  vec2 raw = (v_uv - 0.5) * vec2(aspect, 1.0) * 2.0;

  float R = u_radius;

  // --- the shape, before the light -------------------------------------
  //
  // A soft body with volume does not just wobble in place: pushed anywhere, it compresses along the
  // line of the push and bulges sideways, and it rings back and forth past its rest shape. That is what
  // this does — squash along the direction of the pointer, bulge across it — and the sign flip comes
  // from the spring in the renderer, which is what makes it jelly rather than a dent.
  vec2 direction = length(u_pointer) > 0.0001 ? normalize(u_pointer) : vec2(1.0, 0.0);
  float squash = clamp(u_wobble, -1.0, 1.0) * u_pointerStrength;
  float along = dot(raw, direction);
  vec2 sideways = raw - direction * along;
  vec2 p = direction * (along * (1.0 - 0.20 * squash)) + sideways * (1.0 + 0.14 * squash);
  float r = length(p);

  // --- what the pointer is doing to the shell --------------------------
  //
  // Measured in the undeformed space, because it is about where the pointer is rather than about where
  // the surface ended up: the ring travels outward from the touch, and the light gathers there.
  float pointerDist = length(raw - u_pointer);
  // A soft, local falloff. Steep enough that the far side of the ball is untouched, wide enough
  // that the lit area is a pool rather than a pixel.
  float touch = exp(-pointerDist * 2.4);
  float pointerLight = u_pointerStrength * (0.55 + 0.45 * abs(u_wobble));

  // A travelling ripple on top of the squash, so the surface itself reads as a membrane rather than
  // as a scaled shape. The wave runs outward from the touch point.
  float ripple = sin(pointerDist * 13.0 - u_time * 5.0) * 0.022 * abs(u_wobble) * exp(-pointerDist * 2.0);
  float R_local = R + ripple;

  // The shell boundary. The reference exposes this as edgeSoftness; it stays small because a
  // blurred silhouette reads as a smudge rather than as glass. Backticks are avoided inside these
  // shader strings because the GLSL lives in a TypeScript template literal and one would end it.
  float edge = 0.006;
  float inside = 1.0 - smoothstep(R_local - edge, R_local + edge, r);
  float outside = 1.0 - inside;

  // --- composition ------------------------------------------------------

  // How light the surface under the orb is, from its luminance: 0 on a dark page, 1 on a light one.
  // The edges sit far from both themes' canvases, so this is exactly 0 on the dark theme (and on the
  // palette's own default canvas).
  float surfaceLight = smoothstep(0.35, 0.75, dot(u_canvas, vec3(0.2126, 0.7152, 0.0722)));

  bool classic = u_style > 0.5 && u_style < 1.5;
  // Only the ball has an interior. Most of the canvas is the light around it, where the colour is the halo's whatever
  // the glass would have been, so the interior is not computed there: on a machine that draws WebGL with its CPU, a large
  // orb otherwise costs frames.
  vec3 glass = vec3(0.0);
  if (inside > 0.0) {
    if (classic) {
      glass = classicGlass(p, r, R_local, inside, touch, surfaceLight);
    } else {
      glass = deepShell(p, r, R_local, inside, touch);
    }
  }

  // The pool of light at the pointer. It is added on both sides of the silhouette, because a
  // highlight that stops dead at the edge reads as something painted inside the ball; what is
  // being drawn is light arriving from wherever the mouse is.
  //
  // Which is also why it has to give way at the edge. Outside the shell this light is drawn as its own
  // additive layer, so a pointer taken to the rim paints a wide pool whose outer boundary is the canvas's -
  // the round edge that should never be visible. Reach is where the pointer is as a share of the shell's
  // radius: full light inside 60% of it, nothing at the rim, and what survives in between is concentrated
  // into a smaller pool rather than spread as wide as before.
  float pointerReach = clamp(length(u_pointer) / max(R, 0.0001), 0.0, 1.4);
  float reachFalloff = 1.0 - smoothstep(0.60, 0.97, pointerReach);
  vec3 flare =
    (u_highlight * 0.30 + u_glowColor * 0.45) *
    pow(touch, mix(1.5, 4.5, 1.0 - reachFalloff)) *
    pointerLight *
    reachFalloff;
  glass += flare;

  // --- alpha -------------------------------------------------------------
  //
  // The orb is composited rather than painted onto a background of its own. That matters wherever
  // it sits on something that is not the page: a rectangle of the page's colour behind a small orb
  // in the header is visible as a box, and hardcoding a background per usage makes the orb's
  // appearance depend on where it was put.
  //
  // Output is premultiplied, and the renderer blends with ONE, ONE_MINUS_SRC_ALPHA. The glow is
  // therefore additive — the colour it carries is added to whatever is behind it, which is what a
  // glow does.
  // The falloff is steep so the orb sits in its own light without washing purple over the whole
  // canvas — which is only visible at all now that the canvas is transparent.
  // The signature orb's glow reaches a little further and takes some of the cyan, and is gone before the canvas ends.
  float glowMask = exp(-max(0.0, r - R) * (classic ? 16.0 : 11.0)) * outside;
  float within = 1.0 - smoothstep(0.86, 1.0, length(raw));
  if (!classic) glowMask *= within;
  vec3 haloLight = classic ? u_glowColor : mix(u_glowColor, u_colorB, 0.2);
  // On a light page a dim glow colour at high opacity is darker than the page, so the glow reads as
  // a grey shadow ring. There the glow is its own colour at an opacity set by the glow strength: a
  // tinted aura, which is what light looks like on a bright surface.
  vec3 haloColor = mix(haloLight * u_glow * 1.1, haloLight, surfaceLight);
  float haloOpacity = mix(0.9, clamp(u_glow * (classic ? 1.5 : 1.15), 0.0, 0.9), surfaceLight);
  vec3 col = mix(haloColor + flare, glass, inside);
  // The flare carries its own opacity outside the shell, or a premultiplied colour added where
  // alpha is zero is invisible: the light would be computed every frame and never drawn.
  float flareAlpha = clamp(dot(flare, vec3(0.3333)) * 1.8, 0.0, 0.85) * outside;
  float alpha = clamp(inside + glowMask * haloOpacity + flareAlpha, 0.0, 1.0);

  // On a light page the deep glass casts a violet shadow below itself, under the glow and inside the canvas.
  float shadow = classic ? 0.0 : surfaceLight * 0.32
    * (1.0 - smoothstep(-0.06, 0.20, length(raw - vec2(0.0, -0.11)) - R * 0.90))
    * within * outside;

  gl_FragColor = vec4(col * alpha + vec3(0.31, 0.22, 0.82) * shadow * (1.0 - alpha), alpha + shadow * (1.0 - alpha));
}
`;

/**
 * The palette the reference URL specified, as linear-ish RGB triples.
 *
 * Kept as data so a test can check the shader's uniforms against what the design asked for, and
 * so nothing has to be re-derived from the URL by hand. It lives in the design tokens, beside each
 * preset's palette, because the theme audit measures the light these colours add to the page: one
 * copy, so the audit measures the Orb that is drawn.
 */
export const ORB_PALETTE = ORB_BASE_PALETTE;

export const ORB_SHAPE = {
  radius: 0.72,
  exposure: 2.0,
  chromatic: 0.42,
  glow: 0.30,
  sheen: 0.28,
} as const;

/**
 * The interiors the shader can draw, in `u_style` order: index 0 is sent as 0.0, and so on.
 *
 * "ribbons" is the signature orb and the default for anything that names no style. "band" is the classic orb.
 */
export const ORB_STYLES = ["ribbons", "band", "pearl", "plasma"] as const;
export type OrbStyle = (typeof ORB_STYLES)[number];

/** The number `u_style` carries for a style. An unknown style draws the ribbons. */
export function orbStyleIndex(style: OrbStyle | undefined): number {
  const index = style === undefined ? 0 : ORB_STYLES.indexOf(style);
  return index < 0 ? 0 : index;
}

export const ORB_SHADER_STATUS = "implemented-glsl-es-1";
