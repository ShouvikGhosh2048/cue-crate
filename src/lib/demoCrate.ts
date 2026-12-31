export const DEMO_CRATE_ID = 'builtin-classical-pd-v8';

export function getDemoCrateUrl(): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}demo-crate.zip`;
}

export async function fetchDemoCrateZipBlob(signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(getDemoCrateUrl(), { signal });
  if (!response.ok) {
    throw new Error(
      `Could not load built-in demo crate (HTTP ${response.status}).`,
    );
  }
  if (typeof response.blob === 'function') {
    return response.blob();
  }
  return new Blob([await response.arrayBuffer()], { type: 'application/zip' });
}
