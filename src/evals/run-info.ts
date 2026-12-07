// Metadata every saved eval run carries, shared by both runners.
import { execSync } from 'node:child_process';

// Which code produced these numbers? Without this, old results can't be compared.
export function gitVersion(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD').toString().trim();
    const dirty = execSync('git status --porcelain').toString().trim() !== '';
    return dirty ? `${sha}+uncommitted` : sha;
  } catch {
    return 'unknown';
  }
}

// File-name friendly timestamp: 2026-12-07T19-31-52
export function fileStamp(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
