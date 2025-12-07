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
import { query } from './db.js'; // Ensure db.js exists and is configured correctly

dotenv.config();
const app = express();
const PORT = process.env.PORT || 5000;

// ========================
// 2️⃣ Configurations
// ========================
const publicPath = path.join(process.cwd(), "public");

// Setup SendGrid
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

// Configure multer for image uploads (max 10MB)
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// ========================
// 4️⃣ Helper functions
// ========================

// Email Helper
async function sendEmail(to, subject, text) {
  if (!process.env.SENDGRID_API_KEY) {
      console.log(`[Mock Email] To: ${to}, Subject: ${subject}`);
      return;
  }
  try {
    await sgMail.send({ to, from: process.env.FROM_EMAIL, subject, text });
    console.log("✅ Email sent to", to);
  } catch (err) {
    console.error("❌ Error sending email:", err.message);
  }
}

// AI Helper
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
async function queryAI(text) {
  if (!OPENAI_API_KEY) {
    console.warn("OPENAI_API_KEY not set. Using offline fallback.");
    return "🤖 ThothMind AI (offline) here! I can't access OpenAI right now.";
  }
  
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
  return "🤖 ThothMind AI (offline) here! I can't access OpenAI right now.";
}

// Security Middleware (Must be defined before Admin Routes)
const requireAdmin = (req, res, next) => {
  const adminKey = req.headers['admin-key']; 
  if (adminKey === process.env.ADMIN_PASSWORD) {
    next(); 
  } else {
    res.status(403).json({ message: "⛔ Unauthorized: Admin access required." });
  }
};

// ========================
// 5️⃣ Routes
// ========================

// --- Landing Pages ---
app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/index.html", (req, res) => res.sendFile(path.join(publicPath, "index.html")));

// --- Registration ---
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
    
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    const verifyLink = `${process.env.BASE_URL}/verify/${token}`;
    await sendEmail(email, "Verify your ThothMind account",
      `Hi ${nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
    );

    res.json({ message: "Registration successful! Check your email to verify.", nickname });

  } catch (err) {
    console.error("Registration error:", err);
    res.status(500).json({ message: "Server error during registration." });
  }
});

// --- Verify Email ---
app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;
  const verifyInvalidPath = path.join(publicPath, 'verify_invalid.html');
  const verifyExpiredPath = path.join(publicPath, 'verify_expired.html');

  try {
    const tokenResult = await query(
      `SELECT email, createdAt FROM verification_tokens WHERE token = $1`,
      [token]
    );
    const record = tokenResult.rows[0];

    if (!record) return res.sendFile(verifyInvalidPath);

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

    res.redirect('/');
  } catch (err) {
    console.error("Verification error:", err);
    res.status(500).sendFile(verifyInvalidPath);
  }
});

// --- Resend Verification ---
app.post("/resend-verification", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email required" });

  try {
    const userResult = await query(`SELECT nickname, verified FROM users WHERE email = $1`, [email]);
    const foundUser = userResult.rows[0];

    if (!foundUser) return res.status(404).json({ message: "User not found" });
    if (foundUser.verified) return res.status(400).json({ message: "Account already verified." });

    const token = crypto.randomBytes(20).toString("hex");
    await query(
      `INSERT INTO verification_tokens (email, token, createdAt) VALUES ($1, $2, NOW())
       ON CONFLICT (email) DO UPDATE SET token = $2, createdAt = NOW()`,
      [email, token]
    );

    const verifyLink = `${process.env.BASE_URL}/verify/${token}`;
    await sendEmail(email, "Verify your ThothMind account",
      `Hi ${foundUser.nickname},\n\nClick this link to verify your email:\n${verifyLink}`
    );

    res.json({ message: "Verification email resent." });
  } catch (err) {
    console.error("Resend verification error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// --- Login ---
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: "Email & password required" });

  try {
    const userResult = await query(`SELECT * FROM users WHERE email = $1`, [email]);
    const foundUser = userResult.rows[0];

    if (!foundUser) return res.status(400).json({ message: "User not found" });
    if (!foundUser.verified) return res.status(400).json({ message: "Email not verified." });

    const match = await bcrypt.compare(password, foundUser.passwordhash);
    if (!match) return res.status(400).json({ message: "Incorrect password" });

    res.json({
      nickname: foundUser.nickname,
      trialUsed: foundUser.trialused,
      avatar: foundUser.avatar || null
    });
  } catch (err){
    console.error("Login error:", err);
    res.status(500).json({ message: "Server error during login." });
  }
});

// --- Free Trial ---
app.post("/trial", async (req, res) => {
  const { email, nickname } = req.body;
  if (!email || !nickname) return res.status(400).json({ message: "Email and nickname required" });

  try {
    const userResult = await query(`SELECT trialused FROM users WHERE email = $1`, [email]);
    let user = userResult.rows[0];

    if (!user) {
      await query(
        `INSERT INTO users (email, nickname, trialUsed, verified) VALUES ($1, $2, true, true)`,
        [email, nickname]
      );
      res.json({ ok: true, message: "Free trial started!", nickname: nickname });
    } else if (user.trialused) {
      return res.status(400).json({ message: "Free trial already used" });
    } else {
      await query(`UPDATE users SET trialUsed = true WHERE email = $1`, [email]);
      res.json({ ok: true, message: "Free trial started!", nickname: nickname });
    }
  } catch (err) {
    console.error("Trial error:", err);
    res.status(500).json({ message: "Server error starting trial." });
  }
});

// --- Update Avatar ---
app.post("/api/avatar", async (req, res) => {
  const { email, avatarData } = req.body;
  if (!email || avatarData === undefined) return res.status(400).json({ message: "Data required." });

  try {
    const result = await query(`UPDATE users SET avatar = $1 WHERE email = $2`, [avatarData, email]);
    if (result.rowCount === 0) return res.status(404).json({ message: "User not found." });
    res.json({ message: "Avatar updated successfully." });
  } catch (err) {
    console.error("Avatar update error:", err);
    res.status(500).json({ message: "Server error updating avatar." });
  }
});

// --- STUDENT: Submit Question ---
app.post("/api/question", async (req, res) => {
  const { question, email, subject } = req.body;
  if (!email || !question) return res.status(400).json({ ok: false, error: "Missing data" });

  try {
    const userResult = await query(`SELECT nickname, verified FROM users WHERE email = $1`, [email]);
    const foundUser = userResult.rows[0];

    if (!foundUser) return res.status(404).json({ ok: false, error: "User not found" });
    if (!foundUser.verified) return res.status(403).json({ ok: false, error: "Verify email first." });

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

// --- ADMIN: Login ---
app.post("/api/admin-login", (req, res) => {
  const { email, password } = req.body;
  // Simple env check
  if (email === process.env.ADMIN_EMAIL && password === process.env.ADMIN_PASSWORD) {
    res.json({ success: true, key: process.env.ADMIN_PASSWORD }); 
  } else {
    res.status(401).json({ success: false, message: "Invalid credentials" });
  }
});

// --- ADMIN: Get Pending Questions (Secured) ---
app.get("/api/get-pending-questions", requireAdmin, async (req, res) => {
  try {
    const result = await query(`SELECT * FROM questions WHERE status = 'pending' ORDER BY time DESC`);
    res.json(result.rows);
  } catch (err) {
    console.error("Get pending questions error:", err);
    res.status(500).json([]);
  }
});

// --- ADMIN: Handle Question (Secured) ---
app.get("/api/handle-question", requireAdmin, async (req, res) => {
  const { id, action } = req.query;
  if (!id || !action) return res.status(400).json({ message: "Missing ID or action." });

  const newStatus = (action === 'accept') ? 'accepted' : 'rejected';

  try {
    const result = await query(
      `UPDATE questions SET status = $1 WHERE id = $2 AND status = 'pending' RETURNING status`,
      [newStatus, id]
    );

    if (result.rowCount === 0) return res.status(404).json({ message: "Question not found or handled." });

    if (newStatus === 'accepted') {
      // ✅ Use environment variable for the link
      const link = process.env.GOOGLE_MEET_LINK || "https://meet.google.com/default-link-error";
      res.json({ message: "accepted", meetLink: link });
    } else {
      res.json({ message: "rejected", meetLink: null });
    }
  } catch (err) {
    console.error("Handle error:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// --- STUDENT: Check Status (Polling) ---
// ✅ This is the critical missing piece for index.html
app.get('/api/check-status', async (req, res) => {
    const userEmail = req.query.email;
    if (!userEmail) return res.status(400).json({ error: "Email required" });

    try {
        // Find the most recent question for this student
        const result = await query(
            `SELECT * FROM questions WHERE studentEmail = $1 ORDER BY time DESC LIMIT 1`,
            [userEmail]
        );
        
        const latestQuestion = result.rows[0];

        // If the question exists and the status is 'accepted'
        if (latestQuestion && latestQuestion.status === 'accepted') {
            const link = process.env.GOOGLE_MEET_LINK || "https://meet.google.com/default-link-error";
            res.json({ meetLink: link });
        } else {
            // Still pending or rejected
            res.json({ meetLink: null });
        }
    } catch (err) {
        console.error("Check status error:", err);
        res.json({ meetLink: null }); // Fail gracefully
    }
});

// --- STUDENT: Check for Reply (Legacy - can keep for now) ---
app.get("/api/check-for-reply", async (req, res) => {
  const { email } = req.query;
  if (!email) return res.status(400).json({ message: "No email provided." });

  try {
    const result = await query(
      `SELECT id, subject, status FROM questions 
       WHERE studentEmail = $1 AND (status = 'accepted' OR status = 'rejected')
       ORDER BY time DESC LIMIT 1`,
      [email]
    );

    const repliedQuestion = result.rows[0];
    if (!repliedQuestion) return res.json({}); 

    let replyMessage = "";
    if (repliedQuestion.status === 'accepted') {
      const meetLink = process.env.GOOGLE_MEET_LINK;
      replyMessage = `Your question about "${repliedQuestion.subject}" was accepted! 
                      <br><br> <a href="${meetLink}" target="_blank" style="font-weight:bold; color:green;">Click to Join Meet</a>`;
    } else {
      replyMessage = `We're sorry, your question about "${repliedQuestion.subject}" was not accepted.`;
    }
    
    await query(`UPDATE questions SET status = 'delivered' WHERE id = $1`, [repliedQuestion.id]);
    res.json({ message: replyMessage });

  } catch (err) {
    console.error("Check for reply error:", err);
    res.status(500).json({ message: "Server error checking for reply." });
  }
});

// --- AI Chat ---
app.post("/api/ai", async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ ok: false, error: "Missing message" });

  try {
    const reply = await queryAI(message);
    await query(`INSERT INTO chat_history (kind, text) VALUES ('you', $1)`, [message]);
    await query(`INSERT INTO chat_history (kind, text) VALUES ('system', $1)`, [reply]);
    res.json({ ok: true, reply });
  } catch (err) {
    console.error("AI Error:", err);
    res.status(500).json({ ok: false, error: "Error processing AI chat." });
  }
});

app.get("/api/chatHistory", async (req, res) => {
  try {
    const result = await query(`SELECT kind, text, time FROM chat_history ORDER BY time ASC`);
    res.json({ ok: true, chat: result.rows });
  } catch (err) {
    console.error("Error fetching chat history:", err);
    res.status(500).json({ ok: false, chat: [] });
  }
});

app.post("/api/deleteChats", async (req, res) => {
  try {
    await query(`TRUNCATE TABLE chat_history`);
    console.log("🧹 Chat history cleared.");
    res.json({ ok: true, message: "Chat cleared" });
  } catch (err) {
    console.error("❌ Error clearing chat:", err);
    res.status(500).json({ ok: false, error: "Failed to clear chat" });
  }
});

// ========================
// 6️⃣ Start Server
// ========================
app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));

// ==========================================
// 🛠️ DEBUG & FIX ROUTES
// ==========================================
app.get("/fix-db", async (req, res) => {
  try {
    await query("ALTER TABLE users ALTER COLUMN avatar TYPE TEXT");
    res.send("✅ Database Fixed! You can now upload profile pictures.");
  } catch (err) {
    res.send("❌ Database Error: " + err.message);
  }
});

app.get("/test-email", async (req, res) => {
  try {
    const testEmail = process.env.FROM_EMAIL || "test@example.com";
    await sgMail.send({
      to: testEmail, 
      from: testEmail, 
      subject: "Test Email from ThothMind",
      text: "If you see this, SendGrid is working!"
    });
    res.send(`✅ Email sent successfully to ${testEmail}!`);
  } catch (err) {
    console.error(err);
    if (err.response) {
      res.send("❌ SendGrid Error: " + JSON.stringify(err.response.body));
    } else {
      res.send("❌ Email Error: " + err.message);
    }
  }
});