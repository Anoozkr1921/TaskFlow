
export { };

declare global {
    namespace Express {
        interface Request {
            user?: {
                userId: string;
                role: "USER" | "ADMIN";
                workspaceId: string;
            };
        }
    }
}
