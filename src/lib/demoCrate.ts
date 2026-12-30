export const DEMO_CRATE_ID = 'builtin-classical-pd-v8';
export const LEGACY_DEMO_CRATE_IDS = [
  'builtin-classical-cues',
  'builtin-classical-pd-v2',
  'builtin-classical-pd-v3',
  'builtin-classical-pd-v4',
  'builtin-classical-pd-v5',
  'builtin-classical-pd-v6',
  'builtin-classical-pd-v7',
] as const;

export function getDemoCrateUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}demo-crate.zip`;
}

export async function fetchDemoCrateZipBytes(): Promise<Uint8Array> {
  const response = await fetch(getDemoCrateUrl());
  if (!response.ok) {
    throw new Error(
      `Could not load built-in demo crate (HTTP ${response.status}).`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}
