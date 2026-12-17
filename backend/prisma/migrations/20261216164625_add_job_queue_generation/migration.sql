-- AlterTable
ALTER TABLE "jobs" ADD COLUMN     "queue_generation" INTEGER NOT NULL DEFAULT 0;
