// ========================
// 1️⃣ Imports & Config
// ========================
import express from 'express';
import multer from 'multer';
import path from 'path';
import sgMail from '@sendgrid/mail';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fetch from 'node-fetch';
import dotenv from 'dotenv';
import { query } from './db.js';

dotenv.config();
const app = express();
const PORT = process.env.PORT || 5000;

// ========================
// 2️⃣ Configurations
// ========================
const publicPath = path.join(process.cwd(), "public");

if (process.env.SENDGRID_API_KEY) {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
} else {
    console.warn("⚠️ SENDGRID_API_KEY is missing in .env");
}

// ========================
// 3️⃣ Middleware
// ========================
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
app.use(express.static(publicPath, { index: false }));

const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// ========================
// 4️⃣ Database Initialization
// ========================
// This creates the 'chats' table automatically if it doesn't exist
const initDB = async () => {
  try {
    await query(`
      CREATE TABLE IF NOT EXISTS chats (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL,
        subject VARCHAR(100),
        title TEXT,
        messages JSONB,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log("✅ Database 'chats' table checked/created.");
  } catch (err) {
    console.error("❌ DB Init Error:", err);
  }
};
initDB();

// ========================
// 5️⃣ Helper functions
// ========================
async function sendEmail(to, subject, text) {
  if (!process.env.SENDGRID_API_KEY) {
      console.log(`[Mock Email] To: ${to}, Subject: ${subject}`);
      return;
  }
  try {
    await sgMail.send({ to, from: process.env.FROM_EMAIL, subject, text });
  } catch (err) {
    console.error("❌ Error sending email:", err.message);
  }
}

// Admin Middleware
const requireAdmin = (req, res, next) => {
  const adminKey = req.headers['admin-key']; 
  if (adminKey === process.env.ADMIN_PASSWORD) {
    next(); 
  } else {
    res.status(403).json({ message: "⛔ Unauthorized" });
  }
};

// ========================
// 6️⃣ Routes
// ========================

// --- Pages ---
app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
// Note: Rename your main dashboard file to 'dashboard.html' or update this line:
app.get("/dashboard", (req, res) => res.sendFile(path.join(publicPath, "dashboard.html"))); 

// --- Auth Routes (Register/Login/Verify) ---
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password) return res.status(400).json({ message: "All fields required" });

  try {
    const hashed = await bcrypt.hash(password, 10);
    await query(
      `INSERT INTO users (email, nickname, passwordHash, verified) VALUES ($1, $2, $3, false)
       ON CONFLICT (email) DO UPDATE SET nickname = $2, passwordHash = $3`,
      [email, nickname, hashed]
    );

    const token = crypto.randomBytes(20).toString("hex");
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    const verifyLink = `${process.env.BASE_URL}/verify/${token}`;
    await sendEmail(email, "Verify ThothMind", `Click to verify: ${verifyLink}`);
    res.json({ message: "Check email to verify.", nickname });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;
  try {
    const resTok = await query(`SELECT email FROM verification_tokens WHERE token = $1`, [token]);
    if (!resTok.rows[0]) return res.send("Invalid or expired token.");
    
    await query(`UPDATE users SET verified = true WHERE email = $1`, [resTok.rows[0].email]);
    await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);
    res.redirect('/');
  } catch (err) {
    res.status(500).send("Server error");
  }
});

app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const resUser = await query(`SELECT * FROM users WHERE email = $1`, [email]);
    const user = resUser.rows[0];
    if (!user) return res.status(400).json({ message: "User not found" });
    if (!user.verified) return res.status(400).json({ message: "Email not verified" });

    const match = await bcrypt.compare(password, user.passwordhash);
    if (!match) return res.status(400).json({ message: "Wrong password" });

    res.json({ nickname: user.nickname, avatar: user.avatar || null });
  } catch (err){
    res.status(500).json({ message: "Server error" });
  }
});

// --- 🆕 HISTORY ROUTES (DB SYNC) ---

// 1. Get History (for Sidebar)
app.get('/api/history', async (req, res) => {
  const { email } = req.query;
  if(!email) return res.status(400).json([]);
  try {
    // Fetch chats for this user, newest first
    const result = await query(
      'SELECT * FROM chats WHERE email = $1 ORDER BY updated_at DESC', 
      [email]
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'DB error' });
  }
});

// 2. Submit Question (Updates BOTH Tutor Queue AND Chat History)
app.post("/api/question", async (req, res) => {
  const { question, email, subject, chatId } = req.body;
  if (!email || !question) return res.status(400).json({ ok: false, error: "Missing data" });

  try {
    // A. Check User
    const userResult = await query(`SELECT nickname, verified FROM users WHERE email = $1`, [email]);
    if (!userResult.rows[0]?.verified) return res.status(403).json({ ok: false, error: "Verify email first." });

    // B. Add to Tutor Queue (Old Logic)
    await query(
      `INSERT INTO questions (studentEmail, studentNickname, subject, questionText, status)
       VALUES ($1, $2, $3, $4, 'pending')`,
      [email, userResult.rows[0].nickname, subject, question]
    );
    sendEmail(process.env.FROM_EMAIL, "New Question", `New question from ${email}`);

    // C. Add/Update Chat History (New Logic)
    let currentChatId = chatId;
    const answer = "Question received! A tutor is reviewing it now.";

    if (currentChatId) {
      // Update existing chat
      const chatRes = await query('SELECT messages FROM chats WHERE id = $1', [currentChatId]);
      if (chatRes.rows.length > 0) {
        let msgs = chatRes.rows[0].messages;
        msgs.push({ kind: 'you', text: question });
        msgs.push({ kind: 'system', text: answer });
        
        await query(
          'UPDATE chats SET messages = $1, updated_at = NOW() WHERE id = $2',
          [JSON.stringify(msgs), currentChatId]
        );
      }
    } else {
      // Create NEW chat session
      const msgs = [
        { kind: 'you', text: question },
        { kind: 'system', text: answer }
      ];
      const insertRes = await query(
        'INSERT INTO chats (email, subject, title, messages) VALUES ($1, $2, $3, $4) RETURNING id',
        [email, subject, question, JSON.stringify(msgs)]
      );
      currentChatId = insertRes.rows[0].id;
    }

    res.json({ ok: true, message: answer, chatId: currentChatId });

  } catch (err) {
    console.error("Submit error:", err);
    res.status(500).json({ ok: false, error: "Server error" });
  }
});

// --- Admin Handling ---
app.post("/api/admin-login", (req, res) => {
  if (req.body.password === process.env.ADMIN_PASSWORD) {
    res.json({ success: true, key: process.env.ADMIN_PASSWORD });
  } else {
    res.status(401).json({ success: false });
  }
});

// Polling for status updates
app.get('/api/check-status', async (req, res) => {
    const userEmail = req.query.email;
    try {
        const result = await query(
            `SELECT * FROM questions WHERE studentEmail = $1 ORDER BY time DESC LIMIT 1`,
            [userEmail]
        );
        const latest = result.rows[0];
        if (latest && latest.status === 'accepted') {
            res.json({ meetLink: process.env.GOOGLE_MEET_LINK || "https://meet.google.com" });
        } else {
            res.json({ meetLink: null });
        }
    } catch (err) {
        res.json({ meetLink: null });
    }
});

app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));