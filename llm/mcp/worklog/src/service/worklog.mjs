import { WorklogStore } from '../storage/store.mjs';
import { validateId } from '../domain/worklog.mjs';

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
    if (typeof this.storage.readWorklog !== 'function')
      throw new TypeError('worklog storage must provide readWorklog');
    return this.storage.readWorklog(orchestrationId);
  }

  async forceClose(orchestrationId) {
    validateId(orchestrationId, 'orchestration id');
    if (typeof this.storage.forceClose !== 'function')
      throw new Error('force close is not supported by this storage');
    return this.storage.forceClose(orchestrationId, 'viewer');
  }
}
