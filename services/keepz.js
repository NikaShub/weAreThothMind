import crypto from 'crypto';

class KeepzService {
    constructor() {
        this.integratorId = process.env.KEEZP_INTEGRATOR_ID;
        this.receiverId = process.env.KEEZP_RECEIVER_ID; 
        
        // FIX: Handle newlines in .env keys properly
        this.rsaPublicKey = process.env.KEEZP_PUBLIC_KEY_PEM ? process.env.KEEZP_PUBLIC_KEY_PEM.replace(/\\n/g, '\n') : '';
        this.rsaPrivateKey = process.env.KEEZP_PRIVATE_KEY_PEM ? process.env.KEEZP_PRIVATE_KEY_PEM.replace(/\\n/g, '\n') : '';
        
        this.baseUrl = process.env.KEEZP_BASE_URL_PROD; 
    }

    encrypt(data) {
        const aesKey = crypto.randomBytes(32); 
        const iv = crypto.randomBytes(16);     
        const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, iv);
        
        // Encrypt the JSON payload
        const encryptedData = Buffer.concat([
            cipher.update(Buffer.from(JSON.stringify(data), "utf8")),
            cipher.final(),
        ]).toString("base64");

        const encodedKeyIV = `${aesKey.toString("base64")}.${iv.toString("base64")}`;
        
        // FIX: Use standard PEM handling
        const encryptedKeys = crypto.publicEncrypt(
            {
                key: this.rsaPublicKey, // Pass the PEM string directly
                padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: "sha256",
            },
            Buffer.from(encodedKeyIV, "utf8")
        ).toString("base64");

        return { encryptedData, encryptedKeys };
    }

    decrypt(encryptedDataB64, encryptedKeysB64) {
        // FIX: Use standard PEM handling
        const decryptedConcat = crypto.privateDecrypt(
            {
                key: this.rsaPrivateKey, // Pass the PEM string directly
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
        const orderPayload = {
            receiverId: this.receiverId, 
            amount: amount,
            currency: "GEL",
            // Ensure this URL is reachable by the outside world (not localhost)
            callbackUrl: "https://thothmind.net/api/payments/keepz-payment-callback",
            metadata: { email: userEmail } 
        };

        const { encryptedData, encryptedKeys } = this.encrypt(orderPayload);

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
        
        // Handle API errors gracefully
        if (!result.encryptedData) {
            console.error("Keepz API Error:", result);
            throw new Error("Invalid response from payment provider");
        }

        return this.decrypt(result.encryptedData, result.encryptedKeys);
    }
}

export default new KeepzService();