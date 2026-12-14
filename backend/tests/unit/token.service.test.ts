
import { describe, it, expect } from "@jest/globals";
import jwt from "jsonwebtoken";

import { tokenService } from "../../src/modules/auth/token.service.js";
import { env } from "../../src/config/env.js";

describe("Token Service", () => {
    const userId = "550e8400-e29b-41d4-a716-446655440000";
    const familyId = "550e8400-e29b-41d4-a716-446655440001";
    const tokenId = "550e8400-e29b-41d4-a716-446655440002";

    describe("Access token", () => {
        it("should generate a valid access token", () => {
            const token = tokenService.generateAccessToken(
                userId,
                "USER",
                0
            );

            expect(typeof token).toBe("string");

            const decoded = tokenService.verifyAccessToken(token);

            expect(decoded).toMatchObject({
                userId,
                role: "USER",
                tokenVersion: 0,
                sub: userId,
            });
        });
        it("should include the supplied token version in the payload", () => {
            const token = tokenService.generateAccessToken(
                userId,
                "USER",
                5
            );

            const decoded = tokenService.verifyAccessToken(token);

            expect(decoded).toMatchObject({
                userId,
                role: "USER",
                tokenVersion: 5,
            });
        });
        it("should reject an invalid access token", () => {
            expect(() => {
                tokenService.verifyAccessToken("invalid.token.value");
            }).toThrow();
        });

        it("should reject an access token signed with another secret", () => {
            const token = jwt.sign(
                { userId, role: "USER" },
                env.JWT_REFRESH_SECRET,
                { subject: userId }
            );

            expect(() => {
                tokenService.verifyAccessToken(token);
            }).toThrow();
        });
    });

    describe("Refresh token", () => {
        it("should generate a valid refresh token", () => {
            const token = tokenService.generateRefreshToken(
                userId,
                familyId,
                tokenId
            );

            const decoded = tokenService.verifyAndDecodeRefreshToken(token);

            expect(decoded).toEqual({
                userId,
                familyId,
                tokenId,
            });
        });

        it("should include the token ID as JWT ID", () => {
            const token = tokenService.generateRefreshToken(
                userId,
                familyId,
                tokenId
            );

            const decoded = tokenService.verifyRefreshToken(token);

            expect(decoded).toMatchObject({
                sub: userId,
                jti: tokenId,
            });
        });

        it("should reject an invalid refresh token", () => {
            expect(() => {
                tokenService.verifyRefreshToken("invalid.token.value");
            }).toThrow();
        });

        it("should reject a refresh token signed with the access secret", () => {
            const token = jwt.sign(
                {
                    userId,
                    familyId,
                },
                env.JWT_ACCESS_SECRET,
                {
                    subject: userId,
                    jwtid: tokenId,
                }
            );

            expect(() => {
                tokenService.verifyRefreshToken(token);
            }).toThrow();
        });

        it("should reject an expired refresh token", () => {
            const expiredToken = jwt.sign(
                { userId, familyId },
                env.JWT_REFRESH_SECRET,
                {
                    subject: userId,
                    jwtid: tokenId,
                    expiresIn: -1,
                }
            );

            expect(() => {
                tokenService.verifyAndDecodeRefreshToken(expiredToken);
            }).toThrow();
        });

        it("should reject a refresh token without a JWT ID", () => {
            const token = jwt.sign(
                { userId, familyId },
                env.JWT_REFRESH_SECRET,
                { subject: userId }
            );

            expect(() => {
                tokenService.verifyAndDecodeRefreshToken(token);
            }).toThrow("Invalid refresh token payload");
        });

        it("should reject a refresh token without a family ID", () => {
            const token = jwt.sign(
                { userId },
                env.JWT_REFRESH_SECRET,
                {
                    subject: userId,
                    jwtid: tokenId,
                }
            );

            expect(() => {
                tokenService.verifyAndDecodeRefreshToken(token);
            }).toThrow("Invalid refresh token payload");
        });

        it("should reject mismatched subject and user ID", () => {
            const token = jwt.sign(
                {
                    userId,
                    familyId,
                },
                env.JWT_REFRESH_SECRET,
                {
                    subject: "550e8400-e29b-41d4-a716-446655440099",
                    jwtid: tokenId,
                }
            );

            expect(() => {
                tokenService.verifyAndDecodeRefreshToken(token);
            }).toThrow("Invalid refresh token payload");
        });
    });

    describe("Refresh token hashing", () => {
        it("should generate a SHA-256 hash", () => {
            const token = "sample-refresh-token";

            const hash = tokenService.hashRefreshToken(token);

            expect(hash).toMatch(/^[a-f0-9]{64}$/);
        });

        it("should generate the same hash for the same token", () => {
            const token = "sample-refresh-token";

            const firstHash = tokenService.hashRefreshToken(token);
            const secondHash = tokenService.hashRefreshToken(token);

            expect(firstHash).toBe(secondHash);
        });

        it("should generate different hashes for different tokens", () => {
            const firstHash = tokenService.hashRefreshToken("token-one");
            const secondHash = tokenService.hashRefreshToken("token-two");

            expect(firstHash).not.toBe(secondHash);
        });
    });
});
