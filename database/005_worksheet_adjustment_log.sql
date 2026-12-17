-- Prepared only when the user explicitly corrects processed WS for the first
-- time, after a verified safety backup. Never run by startup or the updater.
-- Snapshots intentionally have no FK to records that may be cancelled.
CREATE TABLE kumon.worksheet_adjustment_log (
    adjustment_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    worksheet_used_id INTEGER NOT NULL,
    enrollment_id INTEGER NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('cancel', 'date')),
    before_record JSONB NOT NULL,
    after_record JSONB,
    stock_returned INTEGER NOT NULL CHECK (stock_returned IN (0, 1)),
    reason TEXT NOT NULL,
    actor JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX worksheet_adjustment_log_enrollment_idx
    ON kumon.worksheet_adjustment_log (enrollment_id, adjustment_id DESC);
CREATE INDEX worksheet_adjustment_log_record_idx
    ON kumon.worksheet_adjustment_log (worksheet_used_id, operation, adjustment_id DESC);
