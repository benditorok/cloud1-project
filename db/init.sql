\set ON_ERROR_STOP on
BEGIN;

SELECT format(
    'CREATE ROLE campus_app LOGIN PASSWORD %L',
    btrim(pg_read_file('/run/secrets/db_app_password'), E'\n\r')
) \gexec

CREATE TABLE spots (
    id text PRIMARY KEY,
    name text NOT NULL,
    location text NOT NULL,
    position integer NOT NULL UNIQUE
);

CREATE TABLE reports (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    spot_id text NOT NULL REFERENCES spots (id),
    status text NOT NULL CHECK (status IN ('quiet', 'some-seats', 'full')),
    reported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX reports_spot_history ON reports (spot_id, reported_at DESC, id DESC);

INSERT INTO spots (id, name, location, position) VALUES
    ('north-library', 'North Library', 'Main building · Level 2', 1),
    ('the-atrium', 'The Atrium', 'Main building · Ground floor', 2),
    ('cedar-commons', 'Cedar Commons', 'West wing · Level 1', 3),
    ('quiet-annex', 'Quiet Annex', 'East wing · Level 3', 4);

GRANT SELECT ON spots, reports TO campus_app;
GRANT INSERT (spot_id, status) ON reports TO campus_app;

COMMIT;
