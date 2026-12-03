// A rising horn call over a low drum, resolving to a D-major chord.
// The mono mix keeps the bass and melody on a phone's single speaker.
export const fanfareSeconds = .88;
export function fillMightyFanfare(samples, rate) {
  const horns = [
    [0, 146.83, .36, .19], [.018, 293.66, .19, .29], [.145, 440, .18, .30],
    [.274, 146.83, .55, .15], [.277, 369.99, .47, .14], [.285, 440, .50, .16],
    [.279, 587.33, .59, .34],
  ];
  for (const [start, hz, duration, level] of horns) {
    const first = Math.round(start * rate), length = Math.round(duration * rate);
    for (let n = 0; n < length && first + n < samples.length; n++) {
      const t = n / rate, p = 2 * Math.PI * hz * t;
      const envelope = Math.min(1, t / .029, (duration - t) / (duration * .57));
      const body = (.69 * Math.sin(p) + .22 * Math.sin(2*p) + .09 * Math.sin(3*p));
      samples[first + n] += level * envelope * body;
    }
  }
  const drumLength = Math.min(samples.length, Math.ceil(rate * .25));
  for (let n = 0; n < drumLength; n++) {
    const t = n / rate;
    const p = 2 * Math.PI * (67 * t + 2.4 * (1 - Math.exp(-t / .035)));
    samples[n] += .30 * Math.min(1, t / .004, (.25 - t) / .04) * Math.exp(-t / .069) * Math.sin(p);
  }
}
