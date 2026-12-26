
import { prisma } from "../../config/database.js";

export const authRepository = {
    async findUserByEmail(email: string) {
        return prisma.user.findUnique({
            where: { email },
            select: {
                id: true,
                name: true,
                email: true,
                passwordHash: true,
                role: true,
                status: true,
                tokenVersion: true,
            },
        });
    },

    async findUserById(userId: string) {
        return prisma.user.findUnique({
            where: { id: userId },
            select: {
                id: true,
                role: true,
                status: true,
                tokenVersion: true,
                workspace: {
                    select: {
                        id: true,
                    },
                },
            },
        });
    },

    async createUser(data: {
        name?: string;
        email: string;
        passwordHash: string;
    }) {
        return prisma.$transaction(async (tx) => {
            const user = await tx.user.create({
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

            await tx.workspace.create({
                data: {
                    ownerId: user.id,
                    name: "Personal",
                },
            });

            return user;
        });
    },
};
