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
    const increment = 2 * Math.PI * hz / rate, cosStep = Math.cos(increment), sinStep = Math.sin(increment);
    let sin = 0, cos = 1;
    const end = Math.min(length, samples.length - first);
    for (let n = 0; n < end; n++) {
      const t = n / rate;
      const envelope = Math.min(1, t / .029, (duration - t) / (duration * .57));
      // Rotate by one sample and derive the two overtones from the fundamental.
      // The first Mighty is synthesized while the card lands on the table.
      const body = sin * (.69 + .44 * cos + .09 * (3 - 4 * sin * sin));
      samples[first + n] += level * envelope * body;
      const nextSin = sin * cosStep + cos * sinStep;
      cos = cos * cosStep - sin * sinStep;
      sin = nextSin;
    }
  }
  const drumLength = Math.min(samples.length, Math.ceil(rate * .25));
  const pitchStep = Math.exp(-1 / (rate * .035)), volumeStep = Math.exp(-1 / (rate * .069));
  let pitch = 1, volume = 1;
  for (let n = 0; n < drumLength; n++) {
    const t = n / rate;
    const p = 2 * Math.PI * (67 * t + 2.4 * (1 - pitch));
    samples[n] += .30 * Math.min(1, t / .004, (.25 - t) / .04) * volume * Math.sin(p);
    pitch *= pitchStep;
    volume *= volumeStep;
  }
}
