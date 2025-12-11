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
// Serve static files (HTML, CSS, JS) from the 'public' folder
app.use(express.static(publicPath, { index: false }));

const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// ========================
// 4️⃣ Database Initialization
// ========================
const initDB = async () => {
  try {
    // Create 'chats' table if it doesn't exist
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
    
    // Create 'users' table if it doesn't exist (Safety check)
    await query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        nickname VARCHAR(255),
        passwordHash TEXT,
        verified BOOLEAN DEFAULT FALSE,
        avatar TEXT
      );
    `);

    // Create 'verification_tokens' table if it doesn't exist (Safety check)
    await query(`
      CREATE TABLE IF NOT EXISTS verification_tokens (
        email VARCHAR(255) PRIMARY KEY,
        token TEXT,
        createdAt TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    console.log("✅ Database tables checked/created.");
  } catch (err) {
    console.error("❌ DB Init Error:", err);
  }
};
initDB();

// ========================
// 5️⃣ Helper functions
// ========================
async function sendEmail(to, subject, htmlContent) {
  // If no API key, log it to console (for testing)
  if (!process.env.SENDGRID_API_KEY) {
      console.log(`[Mock Email] To: ${to}, Subject: ${subject}`);
      console.log(`[Content]: ${htmlContent}`);
      return;
  }
  try {
    // Note: 'html' property allows for clickable links
    await sgMail.send({ to, from: process.env.FROM_EMAIL, subject, html: htmlContent });
  } catch (err) {
    console.error("❌ Error sending email:", err.message);
  }
}

// ========================
// 6️⃣ Routes
// ========================

// --- Pages ---
// Serve home.html as the main page
app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/home.html", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/dashboard", (req, res) => res.sendFile(path.join(publicPath, "dashboard.html"))); 

// --- Auth Routes (Register/Login/Verify) ---

// 1. REGISTER
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password) return res.status(400).json({ message: "All fields required" });

  try {
    const hashed = await bcrypt.hash(password, 10);
    
    // Insert or Update User
    await query(
      `INSERT INTO users (email, nickname, passwordHash, verified) VALUES ($1, $2, $3, false)
       ON CONFLICT (email) DO UPDATE SET nickname = $2, passwordHash = $3`,
      [email, nickname, hashed]
    );

    // Generate Token
    const token = crypto.randomBytes(20).toString("hex");
    
    // Store Token
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    // --- CRITICAL FIX: HARDCODED DOMAIN ---
    // This ensures the link is always correct for your live site
    const verifyLink = `https://thothmind.net/verify/${token}`;
    
    const emailHtml = `
      <h3>Welcome to ThothMind!</h3>
      <p>Please verify your email by clicking the link below:</p>
      <p><a href="${verifyLink}" style="padding:10px 15px; background:#0066FF; color:white; text-decoration:none; border-radius:5px;">Verify Account</a></p>
      <p>Or copy this link: ${verifyLink}</p>
    `;

    await sendEmail(email, "Verify Your ThothMind Account", emailHtml);
    
    res.json({ message: "Check your email to verify account.", nickname });
  } catch (err) {
    console.error("Register Error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// 2. VERIFY
app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;
  try {
    // Find the token
    const resTok = await query(`SELECT email FROM verification_tokens WHERE token = $1`, [token]);
    
    if (!resTok.rows[0]) {
        // Token not found -> Redirect with error
        return res.redirect('https://thothmind.net/home.html?error=invalid_token');
    }
    
    const email = resTok.rows[0].email;

    // Mark user as verified
    await query(`UPDATE users SET verified = true WHERE email = $1`, [email]);
    
    // Delete the token so it can't be used again
    await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);

    // --- CRITICAL FIX: REDIRECT WITH SUCCESS FLAG ---
    // This goes back to your site and triggers the "✅" alert
    res.redirect('https://thothmind.net/home.html?verified=true');

  } catch (err) {
    console.error("Verify Error:", err);
    res.redirect('https://thothmind.net/home.html?error=server_error');
  }
});

// 3. LOGIN
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  try {
    const resUser = await query(`SELECT * FROM users WHERE email = $1`, [email]);
    const user = resUser.rows[0];
    
    if (!user) return res.status(400).json({ message: "User not found" });
    if (!user.verified) return res.status(400).json({ message: "Please verify your email first." });

    const match = await bcrypt.compare(password, user.passwordhash);
    if (!match) return res.status(400).json({ message: "Wrong password" });

    res.json({ 
        nickname: user.nickname, 
        avatar: user.avatar || null,
        email: user.email 
    });
  } catch (err){
    console.error("Login Error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// --- 🆕 HISTORY ROUTES (DB SYNC) ---

// 1. Get History (for Sidebar)
app.get('/api/history', async (req, res) => {
  const { email } = req.query;
  if(!email) return res.status(400).json([]);
  try {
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

// 2. Submit Question (Updates Tutor Queue AND Chat History)
app.post("/api/question", async (req, res) => {
  const { question, email, subject, chatId } = req.body;
  if (!email || !question) return res.status(400).json({ ok: false, error: "Missing data" });

  try {
    // A. Check User
    const userResult = await query(`SELECT nickname, verified FROM users WHERE email = $1`, [email]);
    if (!userResult.rows[0]?.verified) return res.status(403).json({ ok: false, error: "Verify email first." });

    // B. Add to Tutor Queue
    await query(
      `INSERT INTO questions (studentEmail, studentNickname, subject, questionText, status)
       VALUES ($1, $2, $3, $4, 'pending')`,
      [email, userResult.rows[0].nickname, subject, question]
    );
    
    // Notify Admin (optional)
    await sendEmail(process.env.FROM_EMAIL, "New Question", `New question from ${email}`);

    // C. Add/Update Chat History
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