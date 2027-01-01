-- For create_order. The app sends a request_id with every new order. If the answer
-- gets lost and it tries again with the same one, the server finds the first order
-- instead of adding a second. Orders from before this, or loaded by a script, have none.
--
-- UNIQUE starts with org_id, so one company's requests can't collide with another's.
ALTER TABLE orders ADD COLUMN request_id uuid;
ALTER TABLE orders ADD UNIQUE (org_id, request_id);

COMMENT ON COLUMN orders.request_id IS
  'Which create_order request made this order, so that a retry does not add it twice.';
