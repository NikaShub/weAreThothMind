import crypto from 'crypto';

class KeepzService {
    constructor() {
        this.integratorId = process.env.KEEZP_INTEGRATOR_ID;
        // 1. Read the Receiver ID here
        this.receiverId = process.env.KEEZP_RECEIVER_ID; 
        
        this.rsaPublicKey = process.env.KEEZP_PUBLIC_KEY_PEM; 
        this.rsaPrivateKey = process.env.KEEZP_PRIVATE_KEY_PEM;
        
        // ⚠️ Make sure this matches the variable name in Render!
        this.baseUrl = process.env.KEEZP_BASE_URL_PROD; 
    }

    encrypt(data) {
        const aesKey = crypto.randomBytes(32); 
        const iv = crypto.randomBytes(16);     
        const cipher = crypto.createCipheriv("aes-256-cbc", aesKey, iv);
        const encryptedData = Buffer.concat([
            cipher.update(Buffer.from(JSON.stringify(data), "utf8")),
            cipher.final(),
        ]).toString("base64");

        const encodedKeyIV = `${aesKey.toString("base64")}.${iv.toString("base64")}`;
        const rsaPublicKey = crypto.createPublicKey({
            key: Buffer.from(this.rsaPublicKey, "base64"),
            format: "der",
            type: "spki",
        });

        const encryptedKeys = crypto.publicEncrypt(
            {
                key: rsaPublicKey,
                padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
                oaepHash: "sha256",
            },
            Buffer.from(encodedKeyIV, "utf8")
        ).toString("base64");

        return { encryptedData, encryptedKeys };
    }

    decrypt(encryptedDataB64, encryptedKeysB64) {
        const rsaPrivateKey = crypto.createPrivateKey({
            key: Buffer.from(this.rsaPrivateKey, "base64"),
            format: "der",
            type: "pkcs8",
        });

        const decryptedConcat = crypto.privateDecrypt(
            {
                key: rsaPrivateKey,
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
            // 2. Add the Receiver ID to the payload
            receiverId: this.receiverId, 
            
            amount: amount,
            currency: "GEL",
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
        return this.decrypt(result.encryptedData, result.encryptedKeys);
    }
}

export default new KeepzService();