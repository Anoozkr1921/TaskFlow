
-- ==========================================
-- DEFERRED TASK PROJECT-HIERARCHY VALIDATION
-- ==========================================

-- The existing BEFORE trigger continues to validate:
-- 1. Workspace ownership immutability.
-- 2. Project existence and active status.
-- 3. Parent existence and active status.
-- 4. Hierarchy cycles.
-- 5. Task soft-deletion restrictions.
--
-- Parent/child project consistency is moved to a
-- deferred constraint trigger so that multi-row
-- project detachment can complete atomically.

-- ==========================================
-- UPDATE IMMEDIATE HIERARCHY VALIDATION
-- ==========================================

CREATE OR REPLACE FUNCTION validate_task_hierarchy()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    parent_deleted_at TIMESTAMPTZ;
    project_deleted_at TIMESTAMPTZ;
    creates_cycle BOOLEAN;
BEGIN

    -- Workspace ownership is immutable.
    IF TG_OP = 'UPDATE'
       AND NEW."workspace_id" IS DISTINCT FROM OLD."workspace_id" THEN

        RAISE EXCEPTION
            'A task cannot be moved to another workspace'
            USING ERRCODE = '23514';

    END IF;

    -- Serialize hierarchy mutations within the workspace.
    PERFORM pg_advisory_xact_lock(
        hashtextextended(NEW."workspace_id"::TEXT, 0)
    );

    -- ======================================
    -- PROJECT VALIDATION
    -- ======================================

    IF NEW."project_id" IS NOT NULL THEN

        SELECT "deleted_at"
        INTO project_deleted_at
        FROM "projects"
        WHERE "id" = NEW."project_id"
          AND "workspace_id" = NEW."workspace_id";

        IF NOT FOUND THEN

            RAISE EXCEPTION
                'Referenced project does not exist in this workspace'
                USING ERRCODE = '23503';

        END IF;

        IF project_deleted_at IS NOT NULL THEN

            RAISE EXCEPTION
                'Cannot assign a task to a deleted project'
                USING ERRCODE = '23514';

        END IF;

    END IF;

    -- ======================================
    -- PARENT VALIDATION
    -- ======================================

    IF NEW."parent_task_id" IS NOT NULL THEN

        SELECT "deleted_at"
        INTO parent_deleted_at
        FROM "tasks"
        WHERE "id" = NEW."parent_task_id"
          AND "workspace_id" = NEW."workspace_id";

        IF NOT FOUND THEN

            RAISE EXCEPTION
                'Parent task does not exist in this workspace'
                USING ERRCODE = '23503';

        END IF;

        IF parent_deleted_at IS NOT NULL THEN

            RAISE EXCEPTION
                'Cannot assign a deleted task as parent'
                USING ERRCODE = '23514';

        END IF;

        -- Parent/child project consistency is checked
        -- by the deferred constraint trigger.

        -- ==================================
        -- CYCLE DETECTION
        -- ==================================

        WITH RECURSIVE ancestors(id, parent_task_id) AS (

            SELECT "id", "parent_task_id"
            FROM "tasks"
            WHERE "id" = NEW."parent_task_id"
              AND "workspace_id" = NEW."workspace_id"

            UNION

            SELECT t."id", t."parent_task_id"
            FROM "tasks" t
            INNER JOIN ancestors a
                ON t."id" = a.parent_task_id
            WHERE t."workspace_id" = NEW."workspace_id"

        )

        SELECT EXISTS (
            SELECT 1
            FROM ancestors
            WHERE "id" = NEW."id"
        )
        INTO creates_cycle;

        IF creates_cycle THEN

            RAISE EXCEPTION
                'Task hierarchy cannot contain cycles'
                USING ERRCODE = '23514';

        END IF;

    END IF;

    -- ======================================
    -- TASK SOFT-DELETION VALIDATION
    -- ======================================

    -- Direct children must be promoted before
    -- their parent can be soft-deleted.

    IF TG_OP = 'UPDATE'
       AND OLD."deleted_at" IS NULL
       AND NEW."deleted_at" IS NOT NULL
       AND EXISTS (
            SELECT 1
            FROM "tasks"
            WHERE "workspace_id" = NEW."workspace_id"
              AND "parent_task_id" = NEW."id"
       ) THEN

        RAISE EXCEPTION
            'Cannot soft-delete a task while child tasks remain attached'
            USING ERRCODE = '23514';

    END IF;

    RETURN NEW;

END;
$$;


-- ==========================================
-- DEFERRED PROJECT-HIERARCHY VALIDATION
-- ==========================================

CREATE OR REPLACE FUNCTION validate_task_project_hierarchy_deferred()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    current_task RECORD;
    related_project_id UUID;
    related_deleted_at TIMESTAMPTZ;
BEGIN

    -- Read the task's final state when the deferred
    -- constraint trigger executes.
    SELECT
        "id",
        "workspace_id",
        "project_id",
        "parent_task_id"
    INTO current_task
    FROM "tasks"
    WHERE "id" = NEW."id";

    -- The task may no longer exist.
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    -- ======================================
    -- VALIDATE AGAINST PARENT
    -- ======================================

    IF current_task."parent_task_id" IS NOT NULL THEN

        SELECT "project_id", "deleted_at"
        INTO related_project_id, related_deleted_at
        FROM "tasks"
        WHERE "id" = current_task."parent_task_id"
          AND "workspace_id" = current_task."workspace_id";

        IF NOT FOUND THEN

            RAISE EXCEPTION
                'Parent task does not exist in this workspace'
                USING ERRCODE = '23503';

        END IF;

        IF related_deleted_at IS NOT NULL THEN

            RAISE EXCEPTION
                'Cannot have a deleted task as parent'
                USING ERRCODE = '23514';

        END IF;

        IF related_project_id IS DISTINCT FROM current_task."project_id" THEN

            RAISE EXCEPTION
                'Parent and child tasks must belong to the same project'
                USING ERRCODE = '23514';

        END IF;

    END IF;

    -- ======================================
    -- VALIDATE AGAINST CHILDREN
    -- ======================================

    IF EXISTS (
        SELECT 1
        FROM "tasks" child
        WHERE child."workspace_id" = current_task."workspace_id"
          AND child."parent_task_id" = current_task."id"
          AND child."project_id" IS DISTINCT FROM current_task."project_id"
    ) THEN

        RAISE EXCEPTION
            'Parent and child tasks must belong to the same project'
            USING ERRCODE = '23514';

    END IF;

    RETURN NULL;

END;
$$;


-- ==========================================
-- DEFERRED CONSTRAINT TRIGGER
-- ==========================================

DROP TRIGGER IF EXISTS "tasks_hierarchy_project_consistency_guard"
ON "tasks";

CREATE CONSTRAINT TRIGGER "tasks_hierarchy_project_consistency_guard"
AFTER INSERT OR UPDATE
ON "tasks"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION validate_task_project_hierarchy_deferred();
