
import { prisma } from "../../config/database.js";

export const authRepository = {
    async findUserByEmail(email: string) {
        return prisma.user.findUnique({
            where: { email },
        });
    },

    async findUserById(userId: string) {
        return prisma.user.findUnique({
            where: { id: userId },
        });
    },

    async createUser(data: {
        name?: string;
        email: string;
        passwordHash: string;
    }) {
        return prisma.user.create({
            data: {
                name: data.name,
                email: data.email,
                passwordHash: data.passwordHash,
            },
            select: {
                id: true,
                name: true,
                email: true,
                role: true,
                createdAt: true,
                status: true,
            },
        });
    },
};
