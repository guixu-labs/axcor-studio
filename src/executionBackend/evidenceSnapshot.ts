import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { EvidenceFileChange } from '../shared/runEvidence';

const excluded = new Set(['.git', 'node_modules', '.venv']);
const maxFiles = 10_000;
const maxBytes = 128 * 1024 * 1024;
const maxTextBytes = 64 * 1024;
const maxDiffBytes = 4 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface FileState {
  hash: string;
  mode: number;
  text?: string;
  omitted?: EvidenceFileChange['omitted'];
}

export type Snapshot = Map<string, FileState>;

export async function snapshotWorkspace(root: string, copyTo?: string): Promise<Snapshot> {
  const files: Snapshot = new Map();
  let entries = 0;
  let bytes = 0;

  async function visit(directory: string): Promise<void> {
    for (const entry of await fs.readdir(path.join(root, directory), { withFileTypes: true })) {
      if (excluded.has(entry.name)) continue;
      if (++entries > maxFiles) throw new Error('The workspace exceeds the 10,000-entry evidence limit.');
      const relative = path.join(directory, entry.name);
      const absolute = path.join(root, relative);
      const target = copyTo && path.join(copyTo, relative);
      if (entry.isDirectory()) {
        if (target) await fs.mkdir(target);
        await visit(relative);
        continue;
      }

      const key = relative.split(path.sep).join('/');
      if (entry.isSymbolicLink() && !target) {
        const link = await fs.readlink(absolute);
        files.set(key, { hash: 'link:' + link, mode: 0, text: link + '\n' });
        continue;
      }
      if (!entry.isFile()) throw new Error(`Unsupported workspace entry: ${key}`);

      const file = await fs.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await file.stat();
        if (!stat.isFile()) throw new Error(`Unsupported workspace entry: ${key}`);
        bytes += stat.size;
        if (bytes > maxBytes) throw new Error('The workspace exceeds the 128 MiB evidence limit.');
        const content = Buffer.alloc(stat.size);
        let offset = 0;
        while (offset < content.length) {
          const { bytesRead } = await file.read(content, offset, content.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        const latest = await file.stat();
        if (offset !== stat.size || latest.size !== stat.size || latest.mtimeMs !== stat.mtimeMs) {
          throw new Error(`File changed while collecting evidence: ${key}`);
        }
        const mode = stat.mode & 0o777;
        const state: FileState = { hash: createHash('sha256').update(content).digest('hex'), mode };
        if (content.length > maxTextBytes) state.omitted = 'limit';
        else {
          try {
            if (content.includes(0)) state.omitted = 'binary';
            else state.text = decoder.decode(content);
          } catch {
            state.omitted = 'binary';
          }
        }
        if (target) {
          await fs.writeFile(target, content, { mode });
          await fs.chmod(target, mode);
        }
        files.set(key, state);
      } finally {
        await file.close();
      }
    }
  }

  await visit('');
  return files;
}

function splitLines(text: string): string[] {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return lines;
}

function diffText(name: string, before?: string, after?: string): string {
  const oldLines = splitLines(before ?? '');
  const newLines = splitLines(after ?? '');
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]
  )
    suffix += 1;
  const start = Math.max(0, prefix - 3);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const contextEnd = Math.min(suffix, 3);
  const line = (marker: string, value: string): string =>
    marker + (value.endsWith('\n') ? value : value + '\n\\ No newline at end of file\n');
  const count = (end: number): string => {
    const size = end + contextEnd - start;
    return `${size ? start + 1 : start},${size}`;
  };
  return (
    `--- ${before === undefined ? '/dev/null' : JSON.stringify('a/' + name)}\n` +
    `+++ ${after === undefined ? '/dev/null' : JSON.stringify('b/' + name)}\n` +
    `@@ -${count(oldEnd)} +${count(newEnd)} @@\n` +
    oldLines
      .slice(start, prefix)
      .map(value => line(' ', value))
      .join('') +
    oldLines
      .slice(prefix, oldEnd)
      .map(value => line('-', value))
      .join('') +
    newLines
      .slice(prefix, newEnd)
      .map(value => line('+', value))
      .join('') +
    oldLines
      .slice(oldEnd, oldEnd + contextEnd)
      .map(value => line(' ', value))
      .join('')
  );
}

export function compareSnapshots(before: Snapshot, after: Snapshot): EvidenceFileChange[] {
  const changes: EvidenceFileChange[] = [];
  let diffBytes = 0;
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const oldFile = before.get(name);
    const newFile = after.get(name);
    if (oldFile?.hash === newFile?.hash && oldFile?.mode === newFile?.mode) continue;
    const change: EvidenceFileChange = { path: name, kind: oldFile ? (newFile ? 'modified' : 'deleted') : 'added' };
    if (oldFile && newFile && oldFile.mode !== newFile.mode) change.modeChanged = true;
    if (oldFile?.hash !== newFile?.hash) {
      const omitted = oldFile?.omitted ?? newFile?.omitted;
      if (omitted) change.omitted = omitted;
      else if (oldFile?.text || newFile?.text) {
        const diff = diffText(name, oldFile?.text, newFile?.text);
        diffBytes += Buffer.byteLength(diff);
        if (diffBytes > maxDiffBytes) change.omitted = 'limit';
        else change.diff = diff;
      }
    }
    changes.push(change);
  }
  return changes;
}
