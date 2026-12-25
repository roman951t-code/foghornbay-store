-- Opaque, keyed digests only. A row holds at most one rolling window of deadlines.
CREATE TABLE "RequestWindow" (
    "key" text PRIMARY KEY CHECK ("key" ~ '^[0-9a-f]{64}$'),
    "deadlines" bigint[] NOT NULL,
    "expiresAt" bigint NOT NULL
);
CREATE INDEX "RequestWindow_expiresAt_idx" ON "RequestWindow" ("expiresAt");

-- One call admits all dimensions together. Sorted upserts serialize competing workers.
-- A denied request rolls back its provisional reservations, including new keys.
CREATE FUNCTION reserve_requests(rules jsonb) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
    now_ms bigint := floor(extract(epoch FROM statement_timestamp()) * 1000);
    rule record;
    hits bigint[];
    deadline bigint;
    wait_ms bigint := 0;
BEGIN
    IF jsonb_array_length(rules) NOT BETWEEN 1 AND 10 THEN
        RAISE EXCEPTION 'Invalid number of request limits';
    END IF;
    BEGIN
        FOR rule IN SELECT * FROM jsonb_to_recordset(rules) AS r(key text, seconds int, capacity int) ORDER BY key
        LOOP
            IF rule.capacity NOT BETWEEN 1 AND 3000 OR rule.seconds NOT BETWEEN 1 AND 2678400 THEN
                RAISE EXCEPTION 'Invalid request budget';
            END IF;
            deadline := now_ms + rule.seconds::bigint * 1000;
            INSERT INTO "RequestWindow" AS w ("key", "deadlines", "expiresAt")
                VALUES (rule.key, ARRAY[deadline], deadline)
                ON CONFLICT ("key") DO UPDATE SET "deadlines" = array_append(w."deadlines", deadline),
                    "expiresAt" = greatest(w."expiresAt", deadline)
                RETURNING "deadlines" INTO hits;
            -- Lock acquisition can reorder requests. Keep actual release times ordered.
            hits := ARRAY(SELECT v FROM unnest(hits) v WHERE v > now_ms ORDER BY v);
            IF cardinality(hits) > rule.capacity THEN
                wait_ms := greatest(wait_ms, hits[cardinality(hits) - rule.capacity] - now_ms);
            ELSE
                UPDATE "RequestWindow" SET "deadlines" = hits WHERE "key" = rule.key;
            END IF;
        END LOOP;
        IF wait_ms > 0 THEN RAISE SQLSTATE 'P0690'; END IF;
    EXCEPTION WHEN SQLSTATE 'P0690' THEN
        NULL;
    END;
    -- Bounded cleanup on traffic. Expired deadlines never affect admission, even before collection.
    DELETE FROM "RequestWindow" WHERE "key" IN (
        SELECT "key" FROM "RequestWindow" WHERE "expiresAt" <= now_ms
        ORDER BY "expiresAt" LIMIT 16 FOR UPDATE SKIP LOCKED
    );
    RETURN ceil(wait_ms / 1000.0)::integer;
END;
$$;
REVOKE EXECUTE ON FUNCTION reserve_requests(jsonb) FROM PUBLIC;
