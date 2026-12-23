
-- Ensure job execution counters and configuration remain valid.

ALTER TABLE jobs
ADD CONSTRAINT jobs_attempts_nonnegative
CHECK (attempts >= 0) NOT VALID;

ALTER TABLE jobs
ADD CONSTRAINT jobs_max_attempts_positive
CHECK ("maxAttempts" >= 1) NOT VALID;

ALTER TABLE jobs
ADD CONSTRAINT jobs_progress_range
CHECK (progress BETWEEN 0 AND 100) NOT VALID;

ALTER TABLE jobs
ADD CONSTRAINT jobs_timeout_positive
CHECK (timeout_ms IS NULL OR timeout_ms > 0) NOT VALID;

ALTER TABLE jobs
ADD CONSTRAINT jobs_execution_generation_nonnegative
CHECK (execution_generation >= 0) NOT VALID;

ALTER TABLE jobs
ADD CONSTRAINT jobs_queue_generation_nonnegative
CHECK (queue_generation >= 0) NOT VALID;

-- Validate existing rows after adding the constraints.

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_attempts_nonnegative;

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_max_attempts_positive;

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_progress_range;

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_timeout_positive;

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_execution_generation_nonnegative;

ALTER TABLE jobs
VALIDATE CONSTRAINT jobs_queue_generation_nonnegative;
