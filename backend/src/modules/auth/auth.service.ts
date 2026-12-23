import bcrypt from "bcrypt";

import { sessionService } from "./session.service.js";
import { authRepository } from "./auth.repository.js";
import type { RegisterInput } from "./auth.validator.js";
import type { LoginInput } from "./auth.validator.js";
import { AppError } from "../../utils/AppError.js";

const SALT_ROUNDS = 12;

export const authService = {
    async register(data: RegisterInput) {
        const existingUser = await authRepository.findUserByEmail(
            data.email
        );

        if (existingUser) {
            throw new AppError("Email is already registered", 409);
        }

        const passwordHash = await bcrypt.hash(
            data.password,
            SALT_ROUNDS
        );

        const user = await authRepository.createUser({
            name: data.name,
            email: data.email,
            passwordHash,
        });

        return user;
    },

    async login(data: LoginInput) {
        const user = await authRepository.findUserByEmail(data.email);

        if (!user) {
            throw new AppError("Invalid email or password", 401);
        }

        const isPasswordValid = await bcrypt.compare(
            data.password,
            user.passwordHash
        );

        if (!isPasswordValid) {
            throw new AppError("Invalid email or password", 401);
        }

        // Only active accounts may create new sessions.
        if (user.status !== "ACTIVE") {
            throw new AppError("Your account is not active", 403);
        }

        const session = await sessionService.createSession(
            user.id,
            user.role,
            user.tokenVersion,
        );

        return {
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
            },
            tokens: {
                accessToken: session.accessToken,
                refreshToken: session.refreshToken,
                expiresAt: session.expiresAt,
            },
        };
    },
};