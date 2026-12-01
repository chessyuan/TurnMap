import { openDataService } from '../../../src/background/database';
import type { Result } from '../../../src/shared';

function requireValue<T>(result: Result<T>): T {
  if (!result.ok) throw new Error(result.error.code + ' ' + result.error.message);
  return result.value;
}

// The drawer edits existing groups. Create its initial groups in the extension
// worker using the same persistent B service that owns all production writes.
export async function seedTopics(id: string) {
  const data = requireValue(await openDataService());
  try {
    requireValue(await data.createTopic(id, 'release', '发布'));
    requireValue(await data.createTopic(id, 'risk', '复核'));
    requireValue(await data.setMessageTopics({ conversationId: id, messageId: 'q1' }, ['release']));
    requireValue(await data.setMessageTopics({ conversationId: id, messageId: 'a1' }, ['release', 'risk']));
  } finally {
    data.close();
  }
}
