// ========================
// 1️⃣ Imports & Config
// ========================
import express from 'express';
import multer from 'multer';
import path from 'path';
import sgMail from '@sendgrid/mail';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { query } from './db.js';
import keepzRouter from './routes/callback.js';
import keepzService from './services/keepz.js';

dotenv.config();
const app = express();
const PORT = process.env.PORT || 5000;

const publicPath = path.join(process.cwd(), "public");

if (process.env.SENDGRID_API_KEY) {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
// ... existing middleware ...
app.use(express.static(publicPath, { index: false }));

// ========================
// 🆕 KEEPZ PAYMENT ROUTES
// ========================

// 1. This listens for Keepz to tell your server the payment is finished
app.use('/api/payments', keepzRouter);

// 2. This is what your "Buy" button on the website will call
app.post('/api/initiate-keepz-payment', async (req, res) => {
    const { email, amount } = req.body; 
    try {
        // This calls the service to get a secure link from Keepz
        const order = await keepzService.createOrder(amount, email);
        
        // Return the checkout URL so the browser can redirect the user
        res.json({ checkoutUrl: order.paymentUrl || order.checkoutUrl }); 
    } catch (err) {
        console.error("Keepz Init Error:", err);
        res.status(500).json({ error: "Could not create payment" });
    }
});

// --- Auth ---
// app.post("/register" ...

// ========================
// 2️⃣ Database Init
// ========================
const initDB = async () => {
  try {
    await query(`CREATE TABLE IF NOT EXISTS chats (id SERIAL PRIMARY KEY, email VARCHAR(255) NOT NULL, subject VARCHAR(100), title TEXT, messages JSONB, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);
    
    await query(`CREATE TABLE IF NOT EXISTS users (id SERIAL PRIMARY KEY, email VARCHAR(255) UNIQUE NOT NULL, nickname VARCHAR(255), passwordHash TEXT, verified BOOLEAN DEFAULT FALSE, avatar TEXT, tokens INTEGER DEFAULT 5);`);
    try { await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS tokens INTEGER DEFAULT 5;`); } catch (e) {}

    await query(`CREATE TABLE IF NOT EXISTS verification_tokens (email VARCHAR(255) PRIMARY KEY, token TEXT, createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);

    await query(`CREATE TABLE IF NOT EXISTS questions (id SERIAL PRIMARY KEY, studentEmail VARCHAR(255), studentNickname VARCHAR(255), subject VARCHAR(100), questionText TEXT, status VARCHAR(50) DEFAULT 'pending', time TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`);

    console.log("✅ Database initialized.");
  } catch (err) {
    console.error("❌ DB Init Error:", err);
  }
};
initDB();

// ========================
// 3️⃣ Routes
// ========================

app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/home.html", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/dashboard", (req, res) => res.sendFile(path.join(publicPath, "dashboard.html"))); 

// --- Auth ---
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  try {
    const hashed = await bcrypt.hash(password, 10);
    await query(`INSERT INTO users (email, nickname, passwordHash, verified, tokens) VALUES ($1, $2, $3, false, 5) ON CONFLICT (email) DO UPDATE SET nickname = $2, passwordHash = $3`, [email, nickname, hashed]);

    const token = crypto.randomBytes(20).toString("hex");
    await query(`INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW()) ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`, [email, token]);

    const verifyLink = `https://thothmind.net/verify/${token}`;
    await sendEmail(email, "Verify Account", `<a href="${verifyLink}">Verify Here</a>`);
    res.json({ message: "Check email", nickname });
  } catch (err) { res.status(500).json({ message: "Server error" }); }
});

app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;
  try {
    const resTok = await query(`SELECT email FROM verification_tokens WHERE token = $1`, [token]);
    if (!resTok.rows[0]) return res.redirect('https://thothmind.net/home.html?error=invalid_token');
    
    const email = resTok.rows[0].email;
    await query(`UPDATE users SET verified = true WHERE email = $1`, [email]);
    await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);
    res.redirect('https://thothmind.net/home.html?verified=true');
  } catch (err) { res.redirect('https://thothmind.net/home.html?error=server_error'); }
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const resUser = await query(`SELECT * FROM users WHERE email = $1`, [email]);
    const user = resUser.rows[0];
    if (!user) return res.status(400).json({ message: "User not found" });
    if (!user.verified) return res.status(400).json({ message: "Verify email first." });

    const match = await bcrypt.compare(password, user.passwordhash);
    if (!match) return res.status(400).json({ message: "Wrong password" });

    res.json({ nickname: user.nickname, avatar: user.avatar, email: user.email, tokens: user.tokens });
  } catch (err){ res.status(500).json({ message: "Server error" }); }
});

// --- Debug Buy ---
app.post('/api/debug-buy', async (req, res) => {
    const { email } = req.body;
    try {
        await query("UPDATE users SET tokens = tokens + 5 WHERE email = $1", [email]);
        const result = await query("SELECT tokens FROM users WHERE email = $1", [email]);
        res.json({ ok: true, newBalance: result.rows[0].tokens });
    } catch (err) { res.status(500).json({ ok: false }); }
});

// --- Get Balance ---
app.get('/api/user-balance', async (req, res) => {
    const { email } = req.query;
    try {
        const result = await query("SELECT tokens FROM users WHERE email = $1", [email]);
        if(result.rows.length > 0) res.json({ tokens: result.rows[0].tokens });
        else res.json({ tokens: 0 });
    } catch (err) { res.status(500).json({ tokens: 0 }); }
});

app.get('/api/history', async (req, res) => {
  const { email } = req.query;
  try {
    const result = await query('SELECT * FROM chats WHERE email = $1 ORDER BY updated_at DESC', [email]);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: 'DB error' }); }
});

app.post("/api/question", async (req, res) => {
  const { question, email, subject, chatId } = req.body;
  try {
    const userResult = await query(`SELECT nickname, verified, tokens FROM users WHERE email = $1`, [email]);
    const user = userResult.rows[0];

    if (!user.verified) return res.status(403).json({ ok: false, error: "Verify email" });
    if (user.tokens <= 0) return res.status(402).json({ ok: false, error: "No tokens", code: "NO_TOKENS" });

    await query(`INSERT INTO questions (studentEmail, studentNickname, subject, questionText, status) VALUES ($1, $2, $3, $4, 'pending')`, [email, user.nickname, subject, question]);

    let currentChatId = chatId;
    const answer = "Question sent! Waiting for tutor.";
    if (currentChatId) {
       const chatRes = await query('SELECT messages FROM chats WHERE id = $1', [currentChatId]);
       if(chatRes.rows.length > 0) {
          let msgs = chatRes.rows[0].messages;
          msgs.push({ kind: 'you', text: question });
          msgs.push({ kind: 'system', text: answer });
          await query('UPDATE chats SET messages = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(msgs), currentChatId]);
       }
    } else {
       const msgs = [{ kind: 'you', text: question }, { kind: 'system', text: answer }];
       const insertRes = await query('INSERT INTO chats (email, subject, title, messages) VALUES ($1, $2, $3, $4) RETURNING id', [email, subject, question, JSON.stringify(msgs)]);
       currentChatId = insertRes.rows[0].id;
    }
    res.json({ ok: true, message: answer, chatId: currentChatId });
  } catch (err) { res.status(500).json({ ok: false, error: "Server error" }); }
});

// --- ADMIN ---
app.post("/api/admin-login", (req, res) => {
  if (req.body.password === process.env.ADMIN_PASSWORD) res.json({ success: true, key: process.env.ADMIN_PASSWORD });
  else res.status(401).json({ success: false });
});

app.get('/api/get-pending-questions', async (req, res) => {
    const adminKey = req.headers['admin-key'];
    if (adminKey !== process.env.ADMIN_PASSWORD) return res.status(403).json({ error: "Unauthorized" });
    try {
        const result = await query("SELECT * FROM questions WHERE status = 'pending' ORDER BY time ASC");
        res.json(result.rows);
    } catch (err) { res.status(500).json({ error: "DB Error" }); }
});

// --- HANDLE QUESTION (Deduct Logic) ---
app.get('/api/handle-question', async (req, res) => {
    const adminKey = req.headers['admin-key'];
    if (adminKey !== process.env.ADMIN_PASSWORD) return res.status(403).json({ error: "Unauthorized" });

    const { id, action } = req.query;

    try {
        if (action === 'accept') {
            const qResult = await query("SELECT studentEmail FROM questions WHERE id = $1", [id]);
            if (qResult.rows.length === 0) return res.status(404).json({ message: "Question not found" });
            
            const studentEmail = qResult.rows[0].studentemail || qResult.rows[0].studentEmail;

            // 🔻 THIS IS THE TOKEN DEDUCTION LINE 🔻
            await query("UPDATE users SET tokens = tokens - 1 WHERE email = $1", [studentEmail]);
            
            await query("UPDATE questions SET status = 'accepted' WHERE id = $1", [id]);
            res.json({ meetLink: process.env.GOOGLE_MEET_LINK || "https://meet.google.com" });
        } else {
            // If rejected, we DO NOT deduct token.
            await query("UPDATE questions SET status = 'rejected' WHERE id = $1", [id]);
            res.json({ meetLink: null });
        }
    } catch (err) {
        res.status(500).json({ message: "DB Error: " + err.message });
    }
});

// --- CHECK STATUS (Updated for Rejection) ---
app.get('/api/check-status', async (req, res) => {
    const userEmail = req.query.email;
    try {
        const result = await query(`SELECT * FROM questions WHERE studentEmail = $1 ORDER BY time DESC LIMIT 1`, [userEmail]);
        const latest = result.rows[0];
        
        if (!latest) return res.json({ status: 'none' });

        if (latest.status === 'accepted') {
            res.json({ status: 'accepted', meetLink: process.env.GOOGLE_MEET_LINK || "https://meet.google.com" });
        } else if (latest.status === 'rejected') {
            res.json({ status: 'rejected' });
        } else {
            res.json({ status: 'pending' });
        }
    } catch (err) { res.json({ status: 'error' }); }
});

app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));