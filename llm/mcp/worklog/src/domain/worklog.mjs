export const actors = new Set([
  'orchestrator',
  'investigator',
  'ideator',
  'executor',
  'tester',
  'reviewer',
  'critic',
  'researcher',
]);
export const availableActors = () => [...actors].join(', ');
export const tags = new Set(['think', 'find', 'decision', 'done', 'question', 'progress']);
export const availableTags = () => [...tags].join(', ');

export function validateActor(actor) {
  if (!actors.has(actor))
    throw new Error(`invalid actor "${actor}"; available actors: ${availableActors()}`);
}
export function validateMainActor(actor, message = 'only orchestrator may act as the main actor') {
  validateActor(actor);
  if (actor !== 'orchestrator') throw new Error(message);
}
export function validatePeerActor(actor) {
  validateActor(actor);
  if (actor === 'orchestrator') throw new Error('orchestrator may not act as a peer');
}
export function validateTag(tag) {
  if (!tags.has(tag)) throw new Error(`invalid tag: ${tag}; available tags: ${availableTags()}`);
}
export function validateId(value, name) {
  if (!/^[a-f0-9]{8}$/.test(value)) throw new Error(`invalid ${name}`);
}
export function validateFreeForm(value, name) {
  if (/\r|\n/.test(value)) throw new Error(`${name} must not contain carriage returns or newlines`);
}

export function validateSources(sources = []) {
  if (!Array.isArray(sources)) throw new Error('sources must be an array');
  return sources.map((source) => {
    if (!source || typeof source.kind !== 'string' || !source.kind.trim())
      throw new Error('source kind must be a non-empty string');
    const kind = source.kind.trim().toLowerCase();
    if (typeof source.value !== 'string' || !source.value.trim() || /[\0\r\n]/.test(source.value))
      throw new Error('source value must be a non-empty safe string');
    const normalizedValue = source.value.trim();
    if (kind === 'url') {
      let parsed;
      try {
        parsed = new URL(normalizedValue);
      } catch {
        throw new Error('invalid source URL');
      }
      if (!['http:', 'https:'].includes(parsed.protocol))
        throw new Error('unsafe source URL scheme');
    } else if (kind === 'path') {
      const decodedValue = (() => {
        try {
          return decodeURIComponent(normalizedValue);
        } catch {
          return normalizedValue;
        }
      })();
      if ([normalizedValue, decodedValue].some((value) => value.split(/[\\/]+/).includes('..')))
        throw new Error('unsafe source path traversal');
    }
    return {
      kind,
      value: source.value,
    };
  });
}
export function planItems(content) {
  return [...content.matchAll(/^\s+(\d+)\. /gm)].map(([, item]) => Number(item));
}
export function entryItems(content, tag) {
  return new Set(
    [...content.matchAll(new RegExp(`^\\S+ #(\\d+) \\S+ ${tag} `, 'gm'))].map(([, item]) =>
      Number(item),
    ),
  );
}
export function completion(content, linkedQuestions = {}) {
  const planned = planItems(content);
  const done = entryItems(content, 'done');
  const openItems = planned.filter((item) => !done.has(item));
  const localQuestions = new Set(
    [...content.matchAll(/^\S+ #\d+ \S+ question \[question:([^ ]+)/gm)].map(
      ([, questionId]) => questionId,
    ),
  );
  const localAnswers = new Set(
    [...content.matchAll(/^\S+ #\d+ \S+ progress \[response:([^ ]+)/gm)].map(
      ([, questionId]) => questionId,
    ),
  );
  const openQuestions = Object.entries(linkedQuestions)
    .filter(([, question]) => !question.answered)
    .map(([questionId]) => questionId);
  for (const questionId of localQuestions)
    if (!localAnswers.has(questionId) && !openQuestions.includes(questionId))
      openQuestions.push(questionId);
  return {
    complete: openItems.length === 0 && openQuestions.length === 0,
    openItems,
    openQuestions,
  };
}
export function validateAppend(content, item, tag, allowUnreasonedDone = false) {
  const planned = planItems(content);
  const done = entryItems(content, 'done');
  if (!planned.includes(item)) throw new Error(`unknown plan item: ${item}`);
  if (done.has(item)) throw new Error(`plan item already closed: ${item}`);
  if (tag === 'done') {
    const earlierOpen = planned.some((plannedItem) => plannedItem < item && !done.has(plannedItem));
    if (earlierOpen) throw new Error(`cannot close plan item out of order: ${item}`);
    const reasoned = new Set([...entryItems(content, 'think'), ...entryItems(content, 'decision')]);
    if (!allowUnreasonedDone && !reasoned.has(item))
      throw new Error(`plan item requires prior reasoning: ${item}`);
  }
}
