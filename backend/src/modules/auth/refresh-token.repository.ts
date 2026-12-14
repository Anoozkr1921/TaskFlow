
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

    async findById(tokenId: string) {
        return prisma.refreshToken.findUnique({
            where: { id: tokenId },
        });
    },

    async rotate(data: RotateRefreshTokenInput) {
        return prisma.$transaction(
            async (tx) => {
                // Serialize refresh rotation against logout-all.
                await tx.$queryRaw`
                    SELECT id
                    FROM users
                    WHERE id = ${data.newToken.userId}::uuid
                    FOR UPDATE
                `;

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
        return prisma.refreshToken.updateMany({
            where: {
                userId,
                familyId,
                revokedAt: null,
            },
            data: { revokedAt: now },
        });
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
