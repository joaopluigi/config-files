import { readFile } from 'node:fs/promises';
import { WorklogStore } from '../storage/store.mjs';
import { mainPath, readRegistry, entriesFromContent } from '../storage/repository.mjs';
import { validateId } from '../domain/worklog.mjs';

function parseWorkingDirectory(content) {
  return content.match(/^working directory: (.+)$/m)?.[1]?.trim();
}

export class WorklogService {
  constructor(options) {
    this.storage = options?.storage ?? (options?.listWorklogs ? options : new WorklogStore());
  }

  listWorklogs(actor = 'orchestrator') {
    return this.storage.listWorklogs(actor);
  }

  listViewerWorklogs() {
    return this.storage.listViewerWorklogs();
  }

  async readViewerWorklog(orchestrationId) {
    return this.readWorklog(orchestrationId);
  }

  async readWorklog(orchestrationId) {
    validateId(orchestrationId, 'orchestration id');
    if (this.storage.readWorklog) return this.storage.readWorklog(orchestrationId);
    const registry = await readRegistry(orchestrationId);
    const content = await readFile(mainPath(orchestrationId), 'utf8');
    return {
      orchestrationId,
      workingDirectory: parseWorkingDirectory(content),
      actor: registry.actor,
      goal: registry.goal,
      done: registry.done,
      steps: registry.steps,
      entries: entriesFromContent(content),
    };
  }

  async forceClose(orchestrationId) {
    validateId(orchestrationId, 'orchestration id');
    if (typeof this.storage.forceClose !== 'function')
      throw new Error('force close is not supported by this storage');
    return this.storage.forceClose(orchestrationId, 'viewer');
  }
}
