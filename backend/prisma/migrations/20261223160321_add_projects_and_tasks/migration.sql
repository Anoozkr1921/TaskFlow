
-- ==========================================
-- PROJECTS AND TASKS DOMAIN
-- ==========================================

-- ==========================================
-- ENUMS
-- ==========================================

CREATE TYPE "ProjectStatus" AS ENUM (
    'ACTIVE',
    'COMPLETED',
    'ARCHIVED'
);

CREATE TYPE "TaskStatus" AS ENUM (
    'TODO',
    'IN_PROGRESS',
    'BLOCKED',
    'COMPLETED',
    'CANCELLED'
);

CREATE TYPE "TaskPriority" AS ENUM (
    'LOW',
    'MEDIUM',
    'HIGH',
    'URGENT'
);

-- ==========================================
-- PROJECTS TABLE
-- ==========================================

CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,

    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,

    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',

    "start_date" DATE,
    "due_date" DATE,

    "deleted_at" TIMESTAMPTZ(6),

    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- ==========================================
-- TASKS TABLE
-- ==========================================

CREATE TABLE "tasks" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,

    "project_id" UUID,
    "parent_task_id" UUID,

    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,

    "status" "TaskStatus" NOT NULL DEFAULT 'TODO',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',

    "due_date" DATE,
    "completed_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),

    "position" INTEGER NOT NULL DEFAULT 0,

    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tasks_pkey" PRIMARY KEY ("id")
);

-- ==========================================
-- PROJECT INDEXES
-- ==========================================

CREATE INDEX "projects_workspace_id_deleted_at_created_at_idx"
ON "projects"("workspace_id", "deleted_at", "created_at");

CREATE INDEX "projects_workspace_id_status_deleted_at_idx"
ON "projects"("workspace_id", "status", "deleted_at");

CREATE UNIQUE INDEX "projects_workspace_id_id_key"
ON "projects"("workspace_id", "id");

-- ==========================================
-- TASK INDEXES
-- ==========================================

CREATE INDEX "tasks_workspace_id_deleted_at_created_at_idx"
ON "tasks"("workspace_id", "deleted_at", "created_at");

CREATE INDEX "tasks_workspace_id_status_deleted_at_idx"
ON "tasks"("workspace_id", "status", "deleted_at");

CREATE INDEX "tasks_workspace_id_priority_deleted_at_idx"
ON "tasks"("workspace_id", "priority", "deleted_at");

CREATE INDEX "tasks_workspace_id_due_date_deleted_at_idx"
ON "tasks"("workspace_id", "due_date", "deleted_at");

CREATE INDEX "tasks_workspace_id_project_id_deleted_at_position_idx"
ON "tasks"("workspace_id", "project_id", "deleted_at", "position");

CREATE INDEX "tasks_workspace_id_parent_task_id_deleted_at_position_idx"
ON "tasks"("workspace_id", "parent_task_id", "deleted_at", "position");

CREATE INDEX "tasks_project_id_idx"
ON "tasks"("project_id");

CREATE UNIQUE INDEX "tasks_workspace_id_id_key"
ON "tasks"("workspace_id", "id");

-- ==========================================
-- FOREIGN KEYS
-- ==========================================

-- Projects must belong to an existing workspace.
-- Workspace deletion is restricted while projects exist.

ALTER TABLE "projects"
ADD CONSTRAINT "projects_workspace_id_fkey"
FOREIGN KEY ("workspace_id")
REFERENCES "workspaces"("id")
ON DELETE RESTRICT
ON UPDATE RESTRICT;

-- Tasks must belong to an existing workspace.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_workspace_id_fkey"
FOREIGN KEY ("workspace_id")
REFERENCES "workspaces"("id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- A task's project must belong to the same workspace.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_workspace_id_project_id_fkey"
FOREIGN KEY ("workspace_id", "project_id")
REFERENCES "projects"("workspace_id", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- A task's parent must belong to the same workspace.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_workspace_id_parent_task_id_fkey"
FOREIGN KEY ("workspace_id", "parent_task_id")
REFERENCES "tasks"("workspace_id", "id")
ON DELETE RESTRICT
ON UPDATE CASCADE;

-- ==========================================
-- DATA INTEGRITY CHECKS
-- ==========================================

-- Project start date cannot exceed its due date.

ALTER TABLE "projects"
ADD CONSTRAINT "projects_valid_date_range_check"
CHECK (
    "start_date" IS NULL
    OR "due_date" IS NULL
    OR "start_date" <= "due_date"
);

-- A task cannot be its own parent.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_no_self_parent_check"
CHECK (
    "parent_task_id" IS NULL
    OR "parent_task_id" <> "id"
);

-- Completion status and timestamp must agree.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_completion_consistency_check"
CHECK (
    (
        "status" = 'COMPLETED'
        AND "completed_at" IS NOT NULL
    )
    OR
    (
        "status" <> 'COMPLETED'
        AND "completed_at" IS NULL
    )
);

-- Position cannot be negative.

ALTER TABLE "tasks"
ADD CONSTRAINT "tasks_non_negative_position_check"
CHECK ("position" >= 0);

-- ==========================================
-- PROJECT INTEGRITY TRIGGER
-- ==========================================

CREATE OR REPLACE FUNCTION prevent_project_soft_delete_with_tasks()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN

    -- Workspace ownership is immutable.

    IF TG_OP = 'UPDATE'
       AND NEW."workspace_id" IS DISTINCT FROM OLD."workspace_id" THEN

        RAISE EXCEPTION
            'A project cannot be moved to another workspace'
            USING ERRCODE = '23514';

    END IF;

    -- A project cannot be soft-deleted while tasks
    -- remain attached to it.

    IF OLD."deleted_at" IS NULL
       AND NEW."deleted_at" IS NOT NULL THEN

        PERFORM pg_advisory_xact_lock(
            hashtextextended(NEW."workspace_id"::TEXT, 0)
        );

        IF EXISTS (
            SELECT 1
            FROM "tasks"
            WHERE "workspace_id" = NEW."workspace_id"
              AND "project_id" = NEW."id"
        ) THEN

            RAISE EXCEPTION
                'Cannot soft-delete a project while tasks remain attached'
                USING ERRCODE = '23514';

        END IF;

    END IF;

    RETURN NEW;

END;
$$;

CREATE TRIGGER "projects_soft_delete_guard"
BEFORE UPDATE OF "deleted_at", "workspace_id"
ON "projects"
FOR EACH ROW
EXECUTE FUNCTION prevent_project_soft_delete_with_tasks();

-- ==========================================
-- TASK HIERARCHY INTEGRITY TRIGGER
-- ==========================================

CREATE OR REPLACE FUNCTION validate_task_hierarchy()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE

    parent_project_id UUID;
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

        SELECT "project_id", "deleted_at"
        INTO parent_project_id, parent_deleted_at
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

        IF parent_project_id IS DISTINCT FROM NEW."project_id" THEN

            RAISE EXCEPTION
                'Parent and child tasks must belong to the same project'
                USING ERRCODE = '23514';

        END IF;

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
    -- CHILD PROJECT CONSISTENCY
    -- ======================================

    -- Changing a parent's project must not invalidate
    -- the project association of its existing children.

    IF EXISTS (
        SELECT 1
        FROM "tasks"
        WHERE "workspace_id" = NEW."workspace_id"
          AND "parent_task_id" = NEW."id"
          AND "project_id" IS DISTINCT FROM NEW."project_id"
    ) THEN

        RAISE EXCEPTION
            'Cannot change a task project while its children belong to another project'
            USING ERRCODE = '23514';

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

CREATE TRIGGER "tasks_hierarchy_integrity_guard"
BEFORE INSERT OR UPDATE OF
    "workspace_id",
    "project_id",
    "parent_task_id",
    "deleted_at"
ON "tasks"
FOR EACH ROW
EXECUTE FUNCTION validate_task_hierarchy();
