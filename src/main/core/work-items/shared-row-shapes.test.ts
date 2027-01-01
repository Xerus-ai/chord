import { describe, expectTypeOf, it } from 'vitest';
import type { ArtifactRow } from '@shared/artifacts';
import type { CheckpointRow } from '@shared/checkpoints';
import type { AgentSessionRow, RepoRow, WorkItemRow } from '@shared/work-item-rows';
import type { artifacts } from '@main/db/schema-artifacts';
import type { checkpoints } from '@main/db/schema-checkpoints';
import type { agentSessions, repos, workItems } from '@main/db/schema-work-items';

// The renderer reads these rows over RPC and may not import the tables. A column added, dropped or
// made nullable in a table without the same change to its shared shape fails tsc here.
describe('the shared row shapes', () => {
  it('match the columns of their tables', () => {
    expectTypeOf<typeof repos.$inferSelect>().toEqualTypeOf<RepoRow>();
    expectTypeOf<typeof workItems.$inferSelect>().toEqualTypeOf<WorkItemRow>();
    expectTypeOf<typeof agentSessions.$inferSelect>().toEqualTypeOf<AgentSessionRow>();
    expectTypeOf<typeof checkpoints.$inferSelect>().toEqualTypeOf<CheckpointRow>();
    expectTypeOf<typeof artifacts.$inferSelect>().toEqualTypeOf<ArtifactRow>();
  });
});
