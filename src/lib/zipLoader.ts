import {
  DEFAULT_ZIP_LIMITS,
  openZipCrate,
  type ZipSafetyLimits,
} from './zipParserCore';
import type { ParsedZipCrate } from '../types/crate';

export async function parseZipFile(
  file: Blob,
  fallbackName: string,
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  return openZipCrate(file, fallbackName, limits, signal);
}
