
import {
    createCipheriv,
    createDecipheriv,
    randomBytes,
} from "node:crypto";

import { env } from "../config/env.js";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

const ENCRYPTION_KEY = Buffer.from(
    env.REFRESH_TOKEN_ENCRYPTION_KEY,
    "hex"
);

export const cryptoService = {
    encrypt(plaintext: string): string {
        const iv = randomBytes(IV_LENGTH);

        const cipher = createCipheriv(
            ALGORITHM,
            ENCRYPTION_KEY,
            iv
        );

        const encrypted = Buffer.concat([
            cipher.update(plaintext, "utf8"),
            cipher.final(),
        ]);

        const authTag = cipher.getAuthTag();

        return Buffer.concat([
            iv,
            authTag,
            encrypted,
        ]).toString("base64");
    },

    decrypt(encryptedData: string): string {
        const data = Buffer.from(encryptedData, "base64");

        if (data.length < IV_LENGTH + AUTH_TAG_LENGTH + 1) {
            throw new Error("Invalid encrypted data");
        }

        const iv = data.subarray(0, IV_LENGTH);

        const authTag = data.subarray(
            IV_LENGTH,
            IV_LENGTH + AUTH_TAG_LENGTH
        );

        const ciphertext = data.subarray(
            IV_LENGTH + AUTH_TAG_LENGTH
        );

        const decipher = createDecipheriv(
            ALGORITHM,
            ENCRYPTION_KEY,
            iv
        );

        decipher.setAuthTag(authTag);

        return Buffer.concat([
            decipher.update(ciphertext),
            decipher.final(),
        ]).toString("utf8");
    },
};
