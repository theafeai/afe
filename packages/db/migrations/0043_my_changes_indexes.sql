-- My changes (AFE-103): find a person's changes by their numeric GitHub id.
-- Pushes, runs and created deployments already use events_tenant_actor_id_idx
-- (0002). Two partial indexes cover the rest without scanning every pull
-- request or workflow run in the retention window:
-- - the pull request author (`data.author.id`; the event actor is the sender
--   or merger, not the author);
-- - the triggering actor of re-runs and dispatched runs (`actor.triggeredBy`,
--   set only when it differs from the actor, so this index stays small).
-- Measured on 300 000 synthetic events: about 400 ms without, about 20 ms with.
--
-- Note: the migrator runs each file in a transaction, so these are not built
-- CONCURRENTLY. Building them takes a lock that blocks event inserts until the
-- build finishes (one pass over `events`). On very large tenants, apply this
-- migration in a quiet period; webhook deliveries are retried by GitHub and
-- polling catches up afterwards.
CREATE INDEX events_tenant_pr_author_idx
  ON events (tenant_id, ((data -> 'author' ->> 'id')), occurred_at)
  WHERE action IN ('pull_request.opened', 'pull_request.reopened', 'pull_request.synchronized',
                   'pull_request.closed', 'pull_request.merged');

CREATE INDEX events_tenant_triggered_by_idx
  ON events (tenant_id, ((actor -> 'triggeredBy' ->> 'id')), occurred_at)
  WHERE actor ? 'triggeredBy';
