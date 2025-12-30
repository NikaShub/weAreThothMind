import crypto from 'crypto';

class KeepzService {
    constructor() {
        this.integratorId = process.env.KEEZP_INTEGRATOR_ID;
        this.receiverId = process.env.KEEZP_RECEIVER_ID;
        this.baseUrl = process.env.KEEZP_BASE_URL_PROD; // https://gateway.keepz.me/ecommerce-service

        // Format keys to handle newlines correctly
        this.rsaPublicKey = this._formatKey(process.env.KEEZP_PUBLIC_KEY_PEM);
        this.rsaPrivateKey = this._formatKey(process.env.KEEZP_PRIVATE_KEY_PEM);
    }

    _formatKey(keyStr) {
        if (!keyStr) return '';
        return keyStr.replace(/\\n/g, '\n');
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

            // Concatenate AES Key and IV
            const encodedKeyIV = `${aesKey.toString("base64")}.${iv.toString("base64")}`;
            
            // Encrypt using RSA Public Key (OAEP padding)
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
            console.error("Encryption Error:", err.message);
            throw new Error("Failed to encrypt payment data");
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
        console.log("Initiating Keepz Order...");
        
        // 1. Prepare Payload (Must include ALL required fields)
        const orderPayload = {
            amount: amount,
            currency: "GEL",
            receiverId: this.receiverId,
            receiverType: "BRANCH",        // REQUIRED by Keepz
            integratorId: this.integratorId, // REQUIRED by Keepz (inside encrypted data too)
            integratorOrderId: crypto.randomUUID(), // REQUIRED unique ID
            // Note: callbackUrl is often configured statically in the dashboard.
            // If dynamic callbacks are allowed, you can uncomment below:
            // callbackUrl: "https://thothmind.net/api/payments/keepz-payment-callback"
        };

        // 2. Encrypt
        const { encryptedData, encryptedKeys } = this.encrypt(orderPayload);

        // 3. Send Request
        // Endpoint MUST include /api/integrator/order
        const endpoint = `${this.baseUrl}/api/integrator/order`; 

        const response = await fetch(endpoint, {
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
            console.error("Keepz API Error:", JSON.stringify(result));
            throw new Error(result.message || "Payment Gateway Error");
        }

        return this.decrypt(result.encryptedData, result.encryptedKeys);
    }
}

export default new KeepzService();