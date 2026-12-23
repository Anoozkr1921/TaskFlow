import { prisma } from "../../config/database.js";

interface CreateRefreshTokenInput {
    id: string;
    userId: string;
    familyId: string;
    tokenHash: string;
    expiresAt: Date;
}

interface RotateRefreshTokenInput {
    currentTokenId: string;
    newToken: CreateRefreshTokenInput;
    now: Date;
    replacementTokenEncrypted: string;
    replacementTokenExpiresAt: Date;
}

export const refreshTokenRepository = {
    async create(data: CreateRefreshTokenInput) {
        return prisma.refreshToken.create({ data });
    },
    async createSession(data: CreateRefreshTokenInput) {
        return prisma.$transaction(
            async (tx) => {
                const users = await tx.$queryRaw<
                    Array<{
                        id: string;
                        role: string;
                        status: string;
                        tokenVersion: number;
                    }>
                >`
                SELECT
                    id,
                    role::text AS role,
                    status::text AS status,
                    token_version AS "tokenVersion"
                FROM users
                WHERE id = ${data.userId}::uuid
                FOR UPDATE
            `;

                const user = users[0];

                if (!user || user.status !== "ACTIVE") {
                    return null;
                }

                await tx.refreshToken.create({
                    data,
                });

                return user;
            },
            {
                maxWait: 10000,
                timeout: 20000,
            }
        );
    },

    async findById(tokenId: string) {
        return prisma.refreshToken.findUnique({
            where: { id: tokenId },
        });
    },

    async rotate(data: RotateRefreshTokenInput) {
        return prisma.$transaction(
            async (tx) => {
                // Serialize rotation against logout and logout-all.
                const users = await tx.$queryRaw<
                    Array<{ status: string }>
                >`
                    SELECT status::text AS status
                    FROM users
                    WHERE id = ${data.newToken.userId}::uuid
                    FOR UPDATE
                `;

                // Fail closed if the account is missing or inactive.
                if (!users[0] || users[0].status !== "ACTIVE") {
                    return null;
                }

                // Create the replacement token.
                const newToken = await tx.refreshToken.create({
                    data: data.newToken,
                });

                // Revoke the old token.
                const revoked = await tx.refreshToken.updateMany({
                    where: {
                        id: data.currentTokenId,
                        revokedAt: null,
                        expiresAt: { gt: data.now },
                    },
                    data: {
                        revokedAt: data.now,
                        replacedByTokenId: newToken.id,
                        replacementTokenEncrypted:
                            data.replacementTokenEncrypted,
                        replacementTokenExpiresAt:
                            data.replacementTokenExpiresAt,
                    },
                });

                if (revoked.count !== 1) {
                    await tx.refreshToken.delete({
                        where: { id: newToken.id },
                    });

                    return null;
                }

                return newToken;
            },
            {
                maxWait: 10000,
                timeout: 20000,
            }
        );
    },

    async revokeToken(tokenId: string, now: Date) {
        return prisma.refreshToken.updateMany({
            where: {
                id: tokenId,
                revokedAt: null,
            },
            data: { revokedAt: now },
        });
    },

    async revokeFamily(
        userId: string,
        familyId: string,
        now: Date
    ) {
        return prisma.$transaction(
            async (tx) => {
                // Use the same lock as refresh rotation and logout-all.
                await tx.$queryRaw`
                    SELECT id
                    FROM users
                    WHERE id = ${userId}::uuid
                    FOR UPDATE
                `;

                return tx.refreshToken.updateMany({
                    where: {
                        userId,
                        familyId,
                        revokedAt: null,
                    },
                    data: {
                        revokedAt: now,
                    },
                });
            },
            {
                maxWait: 10000,
                timeout: 20000,
            }
        );
    },

    async revokeAllForUser(userId: string, now: Date) {
        return prisma.$transaction(
            async (tx) => {
                // Acquire the same lock used by refresh rotation.
                await tx.$queryRaw`
                    SELECT id
                    FROM users
                    WHERE id = ${userId}::uuid
                    FOR UPDATE
                `;

                // Invalidate all existing access tokens.
                await tx.user.update({
                    where: { id: userId },
                    data: {
                        tokenVersion: { increment: 1 },
                    },
                });

                // Revoke all active refresh tokens.
                return tx.refreshToken.updateMany({
                    where: {
                        userId,
                        revokedAt: null,
                    },
                    data: { revokedAt: now },
                });
            },
            {
                maxWait: 10000,
                timeout: 20000,
            }
        );
    },
};