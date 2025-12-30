import crypto from 'crypto';

class KeepzService {
    constructor() {
        this.integratorId = process.env.KEEZP_INTEGRATOR_ID;
        this.receiverId = process.env.KEEZP_RECEIVER_ID;
        this.baseUrl = process.env.KEEZP_BASE_URL_PROD;

        // 1. ROBUST KEY LOADING (Fixes "System Error" from bad formatting)
        this.rsaPublicKey = this._formatKey(process.env.KEEZP_PUBLIC_KEY_PEM, 'PUBLIC');
        this.rsaPrivateKey = this._formatKey(process.env.KEEZP_PRIVATE_KEY_PEM, 'PRIVATE');
    }

    // Helper to fix newlines in keys automatically
    _formatKey(keyStr, type) {
        if (!keyStr) return '';
        // Replace literal "\n" characters with real newlines
        let formatted = keyStr.replace(/\\n/g, '\n');
        return formatted;
    }

    encrypt(data) {
        try {
            const aesKey = crypto.randomBytes(32);
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, iv);
            const encryptedData = Buffer.concat([
                cipher.update(Buffer.from(JSON.stringify(data), "utf8")),
                cipher.final(),
            ]).toString("base64");

            const encodedKeyIV = `${aesKey.toString("base64")}.${iv.toString("base64")}`;
            
            const encryptedKeys = crypto.publicEncrypt(
                {
                    key: this.rsaPublicKey,
                    padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                    oaepHash: "sha256",
                },
                Buffer.from(encodedKeyIV, "utf8")
            ).toString("base64");

            return { encryptedData, encryptedKeys };
        } catch (err) {
            console.error("❌ Encryption Error (Check Key Format):", err.message);
            throw new Error("Internal Encryption Failed");
        }
    }

    decrypt(encryptedDataB64, encryptedKeysB64) {
        const decryptedConcat = crypto.privateDecrypt(
            {
                key: this.rsaPrivateKey,
                padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: "sha256",
            },
            Buffer.from(encryptedKeysB64, "base64")
        ).toString("utf8");

        const [encodedKey, encodedIV] = decryptedConcat.split(".");
        const aesKey = Buffer.from(encodedKey, "base64");
        const iv = Buffer.from(encodedIV, "base64");

        const decipher = crypto.createDecipheriv("aes-256-cbc", aesKey, iv);
        const decryptedData = Buffer.concat([
            decipher.update(Buffer.from(encryptedDataB64, "base64")),
            decipher.final(),
        ]);
        
        return JSON.parse(decryptedData.toString("utf8"));
    }

    async createOrder(amount, userEmail) {
        // 2. LOGGING TO DEBUG API CONNECTION
        console.log(`🔌 Connecting to Keepz: ${this.baseUrl}/create-order`);
        
        const orderPayload = {
            receiverId: this.receiverId, 
            amount: amount,
            currency: "GEL",
            // Ensure this matches your Render URL (or use localhost + ngrok for testing)
            callbackUrl: "https://thothmind.net/api/payments/keepz-payment-callback",
            metadata: { email: userEmail } 
        };

        const { encryptedData, encryptedKeys } = this.encrypt(orderPayload);

        try {
            const response = await fetch(`${this.baseUrl}/create-order`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    identifier: this.integratorId,
                    encryptedData,
                    encryptedKeys,
                    aes: true 
                })
            });

            const result = await response.json();
            
            if (!response.ok) {
                console.error("❌ Keepz API Error Response:", result);
                throw new Error(`Keepz API Error: ${response.status}`);
            }

            if (!result.encryptedData) {
                throw new Error("Invalid response from Keepz (No data)");
            }

            return this.decrypt(result.encryptedData, result.encryptedKeys);
        } catch (error) {
            console.error("❌ createOrder Failed:", error);
            throw error; 
        }
    }
}

export default new KeepzService();