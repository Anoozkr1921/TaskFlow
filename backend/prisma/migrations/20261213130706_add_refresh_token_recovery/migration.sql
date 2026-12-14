-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN     "replacement_token_encrypted" TEXT,
ADD COLUMN     "replacement_token_expires_at" TIMESTAMPTZ(6);
