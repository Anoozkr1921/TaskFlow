
import { describe, it, expect } from "@jest/globals";

import { cryptoService } from "../../src/utils/crypto.js";

describe("Crypto Service", () => {
    const originalToken = "taskflow-refresh-token-test-value";

    it("should encrypt plaintext", () => {
        const encrypted = cryptoService.encrypt(originalToken);

        expect(encrypted).not.toBe(originalToken);
        expect(encrypted).toEqual(expect.any(String));
    });

    it("should decrypt encrypted plaintext correctly", () => {
        const encrypted = cryptoService.encrypt(originalToken);

        const decrypted = cryptoService.decrypt(encrypted);

        expect(decrypted).toBe(originalToken);
    });

    it("should generate different ciphertexts for the same plaintext", () => {
        const firstEncryption = cryptoService.encrypt(originalToken);
        const secondEncryption = cryptoService.encrypt(originalToken);

        expect(firstEncryption).not.toBe(secondEncryption);
    });

    it("should reject tampered encrypted data", () => {
        const encrypted = cryptoService.encrypt(originalToken);

        const data = Buffer.from(encrypted, "base64");

        // Modify the ciphertext.
        data[data.length - 1] ^= 1;

        const tamperedData = data.toString("base64");

        expect(() => {
            cryptoService.decrypt(tamperedData);
        }).toThrow();
    });

    it("should reject invalid encrypted data", () => {
        expect(() => {
            cryptoService.decrypt("invalid-data");
        }).toThrow("Invalid encrypted data");
    });
});
