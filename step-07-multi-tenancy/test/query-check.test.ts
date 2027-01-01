import { env } from "cloudflare:workers";
import { everyToolKeepsOfficesApart } from "./every-tool";

/*
 * Row-level security hides a query that forgot its org_id filter: the answer is still
 * right, so isolation.test.ts can't notice. Here the same tools run as the owner of
 * the test database, who skips every policy, so a missing filter shows at once.
 */
everyToolKeepsOfficesApart("a role that skips row-level security", env.TEST_OWNER_URL);
