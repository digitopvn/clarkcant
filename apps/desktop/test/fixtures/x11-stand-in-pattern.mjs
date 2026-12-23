/** The colour of one pixel of a stand-in window. No two within 256 pixels of each other are alike, so a crop that is one pixel off does not match. */
export function patternPixel(x, y, seed) {
  return [x & 255, y & 255, (seed * 64 + ((x >> 8) & 7) * 8 + ((y >> 8) & 7)) & 255];
}
