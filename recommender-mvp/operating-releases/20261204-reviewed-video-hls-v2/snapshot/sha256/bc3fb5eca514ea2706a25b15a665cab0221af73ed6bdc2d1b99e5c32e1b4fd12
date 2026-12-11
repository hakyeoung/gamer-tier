import { writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function atomicJSON(directory, name, data) {
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, join(directory, name));
  } finally { rmSync(temporary, { force: true }); }
}
export function checkpointFiles(directory, session, feedback, { preserveSession = false } = {}) {
  const files = [['responses.json', session.response_envelope], ['feedback.json', feedback]];
  if (!preserveSession) files.push(['session.json', session]);
  for (const [name, data] of files)
    atomicJSON(directory, name, data);
}
