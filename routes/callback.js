import express from 'express';
import keepzService from '../services/keepz.js';
import { query } from '../db.js';

const router = express.Router();

router.post('/keepz-payment-callback', async (req, res) => {
    const { encryptedData, encryptedKeys } = req.body;
    
    if (!encryptedData || !encryptedKeys) {
        return res.status(400).send('Invalid Payload'); 
    }

    try {
        const decryptedPayload = keepzService.decrypt(encryptedData, encryptedKeys);
        console.log("🔓 Decrypted Payment:", decryptedPayload);
        
        const { status, metadata } = decryptedPayload;
        const userEmail = metadata?.email;

        if (status === 'SUCCESS' && userEmail) {
            // Logic: Add 10 tokens for a successful purchase
            await query(
                `UPDATE users SET tokens = tokens + 10 WHERE email = $1`,
                [userEmail]
            );
            console.log(`✅ Tokens added to: ${userEmail}`);
        }
        
        return res.status(200).send('OK');
    } catch (error) {
        console.error("⚠️ Callback Error:", error.message);
        return res.status(200).send('Logged'); 
    }
});

export default router;