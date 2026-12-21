// ECHOLITH - Idempotent File System & XML Patch Helpers for Mobile Build Scripts
import fs from 'node:fs';
import path from 'node:path';

export function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function findFileRecursive(dir, targetName) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findFileRecursive(full, targetName);
      if (hit) return hit;
    } else if (entry.isFile() && entry.name === targetName) {
      return full;
    }
  }
  return null;
}

export function readTextFile(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Writes UTF-8 text idempotently (creates parent directories as needed and avoids
 * redundant disk writes when the file already has identical contents).
 */
export function writeTextFileIdempotent(filePath, content) {
  ensureDir(path.dirname(filePath));
  if (fs.existsSync(filePath)) {
    const existing = fs.readFileSync(filePath, 'utf8');
    if (existing === content) {
      return false;
    }
  }
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

/**
 * Inserts `snippet` right before `closingTag` when present in `xml`.
 */
export function insertBeforeXmlTag(xml, closingTag, snippet) {
  if (!xml.includes(closingTag)) {
    return xml;
  }
  return xml.replace(closingTag, `${snippet}${closingTag}`);
}
