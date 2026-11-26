// MONOLITH — Waveform Synthesis & Peak Generator
// Generates natural, organic audio waveform bars for online streams & local files

export function generateSyntheticWaveform(seedStr: string | number, numPeaks = 100): number[] {
  let hash = 0;
  const str = String(seedStr);
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }

  const peaks: number[] = [];
  let currentVal = 0.3;

  for (let i = 0; i < numPeaks; i++) {
    const s1 = Math.sin(i * 0.15 + (hash & 0xff));
    const s2 = Math.cos(i * 0.05 + ((hash >> 8) & 0xff));
    const s3 = Math.sin(i * 0.3 + ((hash >> 16) & 0xff));
    // Simulate kick / snare / groove pulses
    const beat = (i % 8 === 0 || i % 8 === 4) ? 0.35 : (i % 2 === 0 ? 0.15 : 0);
    const raw = Math.abs(0.25 + 0.35 * s1 + 0.2 * s2 + 0.1 * s3 + beat);
    currentVal = currentVal * 0.25 + raw * 0.75;
    peaks.push(Math.min(1.0, Math.max(0.08, Number(currentVal.toFixed(3)))));
  }

  return peaks;
}
