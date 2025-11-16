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
import { query } from './db.js'; // <-- DATABASE IMPORT

dotenv.config(); // <-- Only call once
const app = express();
const PORT = process.env.PORT || 5000; // <-- Use 5000 for Render

// ========================
// 2️⃣ Configurations
// ========================
const publicPath = path.join(process.cwd(), "public");

// Setup SendGrid
sgMail.setApiKey(process.env.SENDGRID_API_KEY);

// ========================
// 3️⃣ Middleware
// ========================
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
app.use(express.static(publicPath, { index: false }));

// Configure multer for image uploads (max 10MB)
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// ========================
// 4️⃣ Helper functions
// ========================

async function sendEmail(to, subject, text) {
  try {
    await sgMail.send({ to, from: process.env.FROM_EMAIL, subject, text });
    console.log("✅ Email sent to", to);
  } catch (err) {
    console.error("❌ Error sending email:", err.message);
  }
}

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
async function queryAI(text) {
  if (OPENAI_API_KEY) {
    try {
      const resp = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "gpt-3.5-turbo",
          messages: [
            { role: "system", content: "You are ThothMind AI, helpful educational assistant." },
            { role: "user", content: text }
          ],
          temperature: 0.7,
          max_tokens: 500
        })
      });
      if (resp.ok) {
        const result = await resp.json();
        return result.choices?.[0]?.message?.content || "🤖 AI replied with empty content";
      } else {
        console.warn("OpenAI API error:", await resp.text());
      }
    } catch (e) {
      console.error("OpenAI request failed:", e.message);
    }
  }
  const lower = text.toLowerCase();
  if (lower.includes("hello") || lower.includes("hi")) return "Hello! 👋 I'm ThothMind AI (offline mode).";
  if (lower.includes("help")) return "I can give study tips, explain concepts, or provide guidance. (Offline mode)";
  return "🤖 ThothMind AI (offline) here! I can't access OpenAI right now.";
}

// ========================
// 5️⃣ Routes
// ========================

// ========================
// ⚠️ ONE-TIME DATABASE SETUP ROUTE ⚠️
// ========================
app.get("/api/setup-database", async (req, res) => {
  try {
    // Create the users table
    await query(`
      CREATE TABLE IF NOT EXISTS users (
        email TEXT PRIMARY KEY,
        nickname TEXT,
        passwordHash TEXT,
        trialUsed BOOLEAN DEFAULT false,
        subscribed BOOLEAN DEFAULT false,
        verified BOOLEAN DEFAULT false,
        avatar TEXT
      );
    `);

    // Create the verification tokens table
    await query(`
      CREATE TABLE IF NOT EXISTS verification_tokens (
        email TEXT PRIMARY KEY,
        token TEXT,
        createdAt TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Create the questions table
    await query(`
      CREATE TABLE IF NOT EXISTS questions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        studentEmail TEXT,
        studentNickname TEXT,
        subject TEXT,
        questionText TEXT,
        status TEXT DEFAULT 'pending',
        time TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // Create the chat history table
    await query(`
      CREATE TABLE IF NOT EXISTS chat_history (
        id SERIAL PRIMARY KEY,
        kind TEXT,
        text TEXT,
        time TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    
    res.status(200).send("✅ Database tables created successfully!");

  } catch (err) {
    console.error("Database setup error:", err);
    res.status(500).send("❌ Error setting up database.");
  }
});

// ========================
// Landing page
// ========================
app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/index.html", (req, res) => res.sendFile(path.join(publicPath, "index.html")));

// ========================
// Registration (DATABASE VERSION)
// ========================
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password)
    return res.status(400).json({ message: "Email, nickname & password required" });

  try {
    const hashed = await bcrypt.hash(password, 10);
    
    await query(
      `INSERT INTO users (email, nickname, passwordHash, verified)
       VALUES ($1, $2, $3, false)
       ON CONFLICT (email) DO UPDATE SET
       nickname = $2, passwordHash = $3, verified = false`,
      [email, nickname, hashed]
    );

    const token = crypto.randomBytes(20).toString("hex");
    
    // Save token, replacing any old one for this email
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    const verifyLink = `${process.env.BASE_URL}/verify/${token}`; // <-- Uses BASE_URL
    await sendEmail(email, "Verify your ThothMind account",
      `Hi ${nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
    );

    res.json({ message: "Registration successful! Check your email to verify.", nickname });

  } catch (err) {
    console.error("Registration error:", err);
    res.status(500).json({ message: "Server error during registration." });
  }
});

// ========================
// Email verification (DATABASE VERSION)
// ========================
app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;

  const verifyInvalidPath = path.join(publicPath, 'verify_invalid.html');
  const verifyExpiredPath = path.join(publicPath, 'verify_expired.html');
  const verifySuccessPath = path.join(publicPath, 'verify_success.html');

  try {
    const tokenResult = await query(
      `SELECT email, createdAt FROM verification_tokens WHERE token = $1`,
      [token]
    );
    const record = tokenResult.rows[0];

    if (!record) {
      return res.sendFile(verifyInvalidPath);
    }

    const createdAt = new Date(record.createdAt);
    const now = new Date();
    const ageInMinutes = (now - createdAt) / 1000 / 60;

    if (ageInMinutes > 60) {
      await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);
      return res.sendFile(verifyExpiredPath);
    }

    const email = record.email;
    await query(`UPDATE users SET verified = true WHERE email = $1`, [email]);
    await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);

    res.sendFile(verifySuccessPath);

  } catch (err) {
    console.error("Verification error:", err);
    res.status(500).sendFile(verifyInvalidPath);
  }
});

// ========================
// Resend verification (DATABASE VERSION)
// ========================
app.post("/resend-verification", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email required" });

  try {
    const userResult = await query(
      `SELECT nickname, verified FROM users WHERE email = $1`,
      [email]
    );
    const foundUser = userResult.rows[0];

    if (!foundUser) {
      return res.status(404).json({ message: "User not found" });
    }
    if (foundUser.verified) {
      return res.status(400).json({ message: "This account is already verified." });
    }

    const token = crypto.randomBytes(20).toString("hex");
    
    // Update or insert new token
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    const verifyLink = `${process.env.BASE_URL}/verify/${token}`; // Uses BASE_URL
    await sendEmail(email, "Verify your ThothMind account",
      `Hi ${foundUser.nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
    );

    res.json({ message: "Verification email resent. Check your inbox." });

  } catch (err) {
    console.error("Resend verification error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// ========================
// Login (DATABASE VERSION)
// ========================
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ message: "Email & password required" });
  }

  try {
    const userResult = await query(
      `SELECT * FROM users WHERE email = $1`,
      [email]
    );
    const foundUser = userResult.rows[0];

    if (!foundUser) {
      return res.status(400).json({ message: "User not found" });
    }
    if (!foundUser.verified) {
      return res.status(400).json({ message: "Email not verified. Check your inbox." });
    }

    const match = await bcrypt.compare(password, foundUser.passwordhash);
    if (!match) {
      return res.status(400).json({ message: "Incorrect password" });
    }

    res.json({
      nickname: foundUser.nickname,
      trialUsed: foundUser.trialused,
      avatar: foundUser.avatar || null
    });

  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Server error during login." });
  }
});

// ========================
// Free trial (DATABASE VERSION)
// ========================
app.post("/trial", async (req, res) => {
  const { email, nickname } = req.body;
  if (!email || !nickname) return res.status(400).json({ message: "Email and nickname required" });

  try {
    const userResult = await query(`SELECT trialused FROM users WHERE email = $1`, [email]);
    let user = userResult.rows[0];

    if (!user) {
      // New user, grant trial
      await query(
        `INSERT INTO users (email, nickname, trialUsed, verified) VALUES ($1, $2, true, true)`,
        [email, nickname]
      );
      res.json({ ok: true, message: "Free trial started!", nickname: nickname });
    } else if (user.trialused) {
      // Existing user, trial already used
      return res.status(400).json({ message: "Free trial already used" });
    } else {
      // Existing user, update to use trial
      await query(`UPDATE users SET trialUsed = true WHERE email = $1`, [email]);
      res.json({ ok: true, message: "Free trial started!", nickname: nickname });
    }
  } catch (err) {
    console.error("Trial error:", err);
    res.status(500).json({ message: "Server error starting trial." });
  }
});

// ========================
// Update User Avatar (DATABASE VERSION)
// ========================
app.post("/api/avatar", async (req, res) => {
  const { email, avatarData } = req.body;

  if (!email || avatarData === undefined) {
    return res.status(400).json({ message: "Email and avatar data are required." });
  }

  try {
    const result = await query(
      `UPDATE users SET avatar = $1 WHERE email = $2`,
      [avatarData, email]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "User not found." });
    }

    res.json({ message: "Avatar updated successfully." });
  
  } catch (err) {
    console.error("Avatar update error:", err);
    res.status(500).json({ message: "Server error updating avatar." });
  }
});

// ========================
// STUDENT: Submit a question (DATABASE VERSION)
// ========================
app.post("/api/question", async (req, res) => {
  const { question, email, subject } = req.body;

  if (!email || !question) {
    return res.status(400).json({ ok: false, error: "Missing email or question" });
  }

  try {
    const userResult = await query(
      `SELECT nickname, verified FROM users WHERE email = $1`,
      [email]
    );
    const foundUser = userResult.rows[0];

    if (!foundUser) {
      return res.status(404).json({ ok: false, error: "User not found" });
    }
    if (!foundUser.verified) {
      return res.status(403).json({ ok: false, error: "Please verify your email." });
    }

    await query(
      `INSERT INTO questions (studentEmail, studentNickname, subject, questionText, status)
       VALUES ($1, $2, $3, $4, 'pending')`,
      [email, foundUser.nickname, subject, question]
    );
    
    sendEmail(process.env.FROM_EMAIL, "New ThothMind Question", `A new question is in the queue.`);
    res.json({ ok: true, message: "Question received! A tutor is reviewing it now." });

  } catch (err) {
    console.error("Submit question error:", err);
    res.status(500).json({ ok: false, error: "Server error submitting question." });
  }
});

// ========================
// ADMIN: Get all pending questions (DATABASE VERSION)
// ========================
app.get("/api/get-pending-questions", async (req, res) => {
  try {
    const result = await query(
      `SELECT * FROM questions WHERE status = 'pending' ORDER BY time DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error("Get pending questions error:", err);
    res.status(500).json([]);
  }
});

// ========================
// ADMIN: Accept or Reject a question (DATABASE VERSION)
// ========================
app.get("/api/handle-question", async (req, res) => {
  const { id, action } = req.query;
  if (!id || !action) {
    return res.status(400).json({ message: "Missing ID or action." });
  }

  const newStatus = (action === 'accept') ? 'accepted' : 'rejected';

  try {
    const result = await query(
      `UPDATE questions SET status = $1 WHERE id = $2 AND status = 'pending' RETURNING status`,
      [newStatus, id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "Question not found or already handled." });
    }

    if (newStatus === 'accepted') {
      res.json({ message: "accepted", meetLink: process.env.GOOGLE_MEET_LINK });
    } else {
      res.json({ message: "rejected", meetLink: null });
    }

  } catch (err) {
    console.error("Handle question error:", err);
    res.status(500).json({ message: "Server error handling question." });
  }
});

// ========================
// STUDENT: Check for a reply (DATABASE VERSION)
// ========================
app.get("/api/check-for-reply", async (req, res) => {
  const { email } = req.query;
  if (!email) {
    return res.status(400).json({ message: "No email provided." });
  }

  try {
    const result = await query(
      `SELECT id, subject, status FROM questions 
       WHERE studentEmail = $1 AND (status = 'accepted' OR status = 'rejected')
       ORDER BY time DESC LIMIT 1`,
      [email]
    );

    const repliedQuestion = result.rows[0];
    if (!repliedQuestion) {
      return res.json({}); // No reply yet
    }

    let replyMessage = "";
    if (repliedQuestion.status === 'accepted') {
      const meetLink = process.env.GOOGLE_MEET_LINK;
      replyMessage = `Your question about "${repliedQuestion.subject}" was accepted! Your tutor is ready. 
                      <br><br> 
                      <a href="${meetLink}" target="_blank" style="padding: 10px 15px; background-color: #22c55e; color: white; text-decoration: none; border-radius: 5px;">
                          Click here to join the Google Meet
                      </a>`;
    }

    if (repliedQuestion.status === 'rejected') {
      replyMessage = `We're sorry, your question about "${repliedQuestion.subject}" was not accepted at this time.`;
    }
    
    await query(`UPDATE questions SET status = 'delivered' WHERE id = $1`, [repliedQuestion.id]);
    res.json({ message: replyMessage });

  } catch (err) {
    console.error("Check for reply error:", err);
    res.status(500).json({ message: "Server error checking for reply." });
  }
});

// ========================
// AI Chat Route (DATABASE VERSION)
// ========================
app.post("/api/ai", async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ ok: false, error: "Missing message" });

  try {
    const reply = await queryAI(message);
    
    await query(
      `INSERT INTO chat_history (kind, text) VALUES ('you', $1)`,
      [message]
    );
    await query(
      `INSERT INTO chat_history (kind, text) VALUES ('system', $1)`,
      [reply]
    );

    res.json({ ok: true, reply });

  } catch (err) {
    console.error("AI Error:", err);
    res.status(500).json({ ok: false, error: "Error processing AI chat." });
  }
});

// ========================
// Fetch chat history (DATABASE VERSION)
// ========================
app.get("/api/chatHistory", async (req, res) => {
  try {
    const result = await query(`SELECT kind, text, time FROM chat_history ORDER BY time ASC`);
    res.json({ ok: true, chat: result.rows });
  } catch (err) {
    console.error("Error fetching chat history:", err);
    res.status(500).json({ ok: false, chat: [] });
  }
});

// ========================
// Delete chat data (DATABASE VERSION)
// ========================
app.post("/api/deleteChats", async (req, res) => {
  try {
    await query(`TRUNCATE TABLE chat_history`); // Deletes all rows
    console.log("🧹 Chat history cleared.");
    res.json({ ok: true, message: "Chat cleared" });
  } catch (err) {
    console.error("❌ Error clearing chat:", err);
    res.status(500).json({ ok: false, error: "Failed to clear chat" });
  }
});

// ========================
// ⚠️ ONE-TIME DATABASE FIX ROUTE ⚠️
// ========================
app.get("/api/fix-database", async (req, res) => {
  try {
    // --- DROP OLD TABLES FIRST to ensure a fresh start ---
    await query(`DROP TABLE IF EXISTS verification_tokens CASCADE;`);
    await query(`DROP TABLE IF EXISTS chat_history CASCADE;`);
    await query(`DROP TABLE IF EXISTS questions CASCADE;`);
    await query(`DROP TABLE IF EXISTS users CASCADE;`);
    console.log("✅ Old tables dropped.");

    // --- RE-CREATE ALL TABLES ---
    await query(`
      CREATE TABLE users (
        email TEXT PRIMARY KEY,
        nickname TEXT,
        passwordHash TEXT,
        trialUsed BOOLEAN DEFAULT false,
        subscribed BOOLEAN DEFAULT false,
        verified BOOLEAN DEFAULT false,
        avatar TEXT
      );
    `);
    await query(`
      CREATE TABLE verification_tokens (
        email TEXT PRIMARY KEY,
        token TEXT,
        createdAt TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await query(`
      CREATE TABLE questions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        studentEmail TEXT,
        studentNickname TEXT,
        subject TEXT,
        questionText TEXT,
        status TEXT DEFAULT 'pending',
        time TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await query(`
      CREATE TABLE chat_history (
        id SERIAL PRIMARY KEY,
        kind TEXT,
        text TEXT,
        time TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    
    res.status(200).send("✅ Database tables DROPPED and RE-CREATED successfully!");

  } catch (err) {
    console.error("Database fix error:", err);
    res.status(500).send("❌ Error fixing database.");
  }
});

// ========================
// Start Server
// ========================
app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));