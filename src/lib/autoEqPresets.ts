// MONOLITH — AutoEQ Headphone Compensation Profiles (10-Band: 32..16K Hz, -8..+8 dB)
'use client';

export interface AutoEqPreset {
  id: string;
  name: string;
  /** 10-band gains in dB matching [32, 64, 125, 250, 500, 1K, 2K, 4K, 8K, 16K] */
  gains: [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
}

export const AUTO_EQ_PRESETS: AutoEqPreset[] = [
  {
    id: 'studio-flat',
    name: 'Studio Flat',
    gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: 'airpods-pro-2',
    name: 'Apple AirPods Pro 2',
    gains: [1, 0.5, -1, -1.5, 0, 0.5, 1.5, 2, 1, 1.5],
  },
  {
    id: 'airpods-3-4',
    name: 'Apple AirPods 3 / 4',
    gains: [3.5, 2.5, 1, -1, -0.5, 0.5, 1.5, 1, -0.5, 1.5],
  },
  {
    id: 'sony-wh-1000xm4',
    name: 'Sony WH-1000XM4',
    gains: [-2, -3.5, -4, -3, -0.5, 1.5, 2.5, 3, 2, 1.5],
  },
  {
    id: 'sony-wh-1000xm5',
    name: 'Sony WH-1000XM5',
    gains: [-1.5, -2.5, -3, -2, 0, 1, 2, 2.5, 1.5, 1],
  },
  {
    id: 'marshall-major-iv',
    name: 'Marshall Major IV',
    gains: [-1, -2.5, -3, -2, 0.5, 2, 2.5, 1.5, -1, 1.5],
  },
  {
    id: 'hyperx-cloud-2',
    name: 'HyperX Cloud II / Alpha',
    gains: [1.5, 0.5, -1.5, -2, 0.5, 1.5, 2.5, 1, -2, 1],
  },
  {
    id: 'galaxy-buds2-pro',
    name: 'Samsung Galaxy Buds2 Pro',
    gains: [0.5, 0, -0.5, -0.5, 0, 0.5, 0, -1, -2, -1],
  },
  {
    id: 'sennheiser-hd-600',
    name: 'Sennheiser HD 600',
    gains: [4.5, 3, 1, -0.5, -0.5, 0, -1, -1.5, 0.5, 1.5],
  },
  {
    id: 'jbl-tune-live',
    name: 'JBL Tune / Live (Bass Balance)',
    gains: [-2.5, -3.5, -3, -1.5, 0.5, 1.5, 2, 2.5, 1, 1],
  },
];

export function getAutoEqPresetById(id: string): AutoEqPreset | undefined {
  return AUTO_EQ_PRESETS.find((p) => p.id === id);
}
