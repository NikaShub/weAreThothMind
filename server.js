// ========================
// 1️⃣ Imports & Config
// ========================
import express from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import sgMail from '@sendgrid/mail';
import bcrypt from 'bcryptjs';
import crypto from 'crypto'; // verification tokens
import fetch from 'node-fetch';
import dotenv from 'dotenv';
import { query } from './db.js'; // <-- ADD THIS
dotenv.config();
dotenv.config();
const app = express();
const PORT = process.env.PORT || 3000;

// ========================
// 2️⃣ Configurations
// ========================
const publicPath = path.join(process.cwd(), "public");
const DATA_PATH = path.join(process.cwd(), "data"); // <-- ADD THIS

// --- Create data directory if it doesn't exist ---
if (!fs.existsSync(DATA_PATH)) {
    fs.mkdirSync(DATA_PATH);
}
// --------------------------------------------------

const USERS_FILE = path.join(DATA_PATH, "users.json"); // <-- CHANGED
const LOG_FILE = path.join(DATA_PATH, "questions.log"); // <-- CHANGED
const CHAT_FILE = path.join(DATA_PATH, "chat.json"); // <-- CHANGED
const VERIFICATION_FILE = path.join(DATA_PATH, "verificationTokens.json"); // <-- CHANGED
const PENDING_QUESTIONS_FILE = path.join(DATA_PATH, "pending_questions.json");

// Setup SendGrid
sgMail.setApiKey(process.env.SENDGRID_API_KEY);

// ========================
// 3️⃣ Middleware
// ========================
// Allow large JSON & URL-encoded requests (up to 10 MB)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));
app.use(express.static(publicPath, { index: false }));

// Configure multer for image uploads (max 10MB)
const upload = multer({ limits: { fileSize: 10 * 1024 * 1024 } });

// ========================
// 4️⃣ Helper functions
// ========================
function readJSON(file, defaultValue = []) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(defaultValue));
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function readTokens() {
  if (!fs.existsSync(VERIFICATION_FILE)) fs.writeFileSync(VERIFICATION_FILE, "{}");
  return JSON.parse(fs.readFileSync(VERIFICATION_FILE, "utf8"));
}

function writeTokens(data) {
  fs.writeFileSync(VERIFICATION_FILE, JSON.stringify(data, null, 2));
}

async function sendEmail(to, subject, text) {
  try {
    await sgMail.send({ to, from: process.env.FROM_EMAIL, subject, text });
    console.log("✅ Email sent to", to);
  } catch (err) {
    console.error("❌ Error sending email:", err);
  }
}

// Add these to your /api/setup-database route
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

await query(`
  CREATE TABLE IF NOT EXISTS chat_history (
    id SERIAL PRIMARY KEY,
    kind TEXT,
    text TEXT,
    time TIMESTAMPTZ DEFAULT NOW()
  );
`);
// ========================
// Registration with verification (DATABASE VERSION)
// ========================
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password)
    return res.status(400).json({ message: "Email, nickname & password required" });

  try {
    const hashed = await bcrypt.hash(password, 10);
    
    // This SQL query replaces "readJSON", "findIndex", "splice", "push", "writeJSON"
    // It safely inserts a new user or updates an existing one
    await query(
      `INSERT INTO users (email, nickname, passwordHash, verified)
       VALUES ($1, $2, $3, false)
       ON CONFLICT (email) DO UPDATE SET
       nickname = $2, passwordHash = $3, verified = false`,
      [email, nickname, hashed]
    );

    // Now, save the token to the database
    const token = crypto.randomBytes(20).toString("hex");
    await query(
      `INSERT INTO verification_tokens (token, email) VALUES ($1, $2)`,
      [token, email]
    );

    // Send the email (this part is the same!)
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
// Update User Avatar (WITH DEBUGGING)
// ========================
app.post("/api/avatar", (req, res) => {
  console.log("\n--- NEW AVATAR REQUEST ---");
  const { email, avatarData } = req.body; 

  console.log("Email received from frontend:", email);

  // This check is updated to allow 'null' but not 'undefined'
  if (!email || avatarData === undefined) {
    console.error("❌ FAILURE: Email or data is missing.");
    return res.status(400).json({ message: "Email and avatar data are required." });
  }

  const users = readJSON(USERS_FILE);
  console.log(`Loading ${users.length} users from ${USERS_FILE}`);
  
  const foundUser = users.find(u => u.email === email);

  if (!foundUser) {
    console.error("❌ FAILURE: User not found in users.json with that email.");
    return res.status(404).json({ message: "User not found." });
  }
  
  console.log("✅ SUCCESS: Found user:", foundUser.nickname);

  // This saves the new avatar (or null if it's being removed)
  foundUser.avatar = avatarData;

  writeJSON(USERS_FILE, users); // Save the updated users file
  console.log("✅ SUCCESS: Data written to users.json!");

  res.json({ message: "Avatar updated successfully." });
  console.log("--- REQUEST FINISHED ---\n");
});

// ========================
// 5️⃣ Routes
// ========================

// Landing page
app.get("/", (req, res) => res.sendFile(path.join(publicPath, "home.html")));
app.get("/index.html", (req, res) => res.sendFile(path.join(publicPath, "index.html")));

// ========================
// Registration with verification
// ========================
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password)
    return res.status(400).json({ message: "Email, nickname & password required" });

  const users = readJSON(USERS_FILE);
  const existingIndex = users.findIndex(u => u.email === email);
  if (existingIndex !== -1) users.splice(existingIndex, 1);

  const hashed = await bcrypt.hash(password, 10);
  const newUser = { email, nickname, passwordHash: hashed, trialUsed: false, subscribed: false, verified: false };
  users.push(newUser);
  writeJSON(USERS_FILE, users);

  const token = crypto.randomBytes(20).toString("hex");
  const tokens = readTokens();
  tokens[token] = { email, createdAt: new Date().toISOString() };
  writeTokens(tokens);

  const verifyLink = `${process.env.BASE_URL}/verify/${token}`;
  await sendEmail(email, "Verify your ThothMind account",
    `Hi ${nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
  );

  res.json({ message: "Registration successful! Check your email to verify.", nickname });
});
// ========================
// Email verification endpoint (DATABASE VERSION)
// ========================
app.get("/verify/:token", async (req, res) => {
  const { token } = req.params;

  // --- Define paths to your HTML files ---
  const verifyInvalidPath = path.join(publicPath, 'verify_invalid.html');
  const verifyExpiredPath = path.join(publicPath, 'verify_expired.html');
  const verifySuccessPath = path.join(publicPath, 'verify_success.html');

  try {
    // 1. Find the token in the database
    const tokenResult = await query(
      `SELECT email, createdAt FROM verification_tokens WHERE token = $1`,
      [token]
    );

    const record = tokenResult.rows[0];

    // 2. Check if the token is valid
    if (!record) {
      // Token is not found (invalid)
      return res.sendFile(verifyInvalidPath);
    }

    // 3. Check if the token is expired (e.g., older than 1 hour)
    const createdAt = new Date(record.createdAt);
    const now = new Date();
    const ageInMinutes = (now - createdAt) / 1000 / 60;

    if (ageInMinutes > 60) {
      // Token is expired, delete it
      await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);
      return res.sendFile(verifyExpiredPath);
    }

    // 4. SUCCESS! Token is valid and not expired
    const email = record.email;
    
    // Update the user's status to "verified" in the users table
    await query(
      `UPDATE users SET verified = true WHERE email = $1`,
      [email]
    );

    // 5. Delete the token (it's been used)
    await query(`DELETE FROM verification_tokens WHERE token = $1`, [token]);

    // Send the success page
    res.sendFile(verifySuccessPath);

  } catch (err) {
    console.error("Verification error:", err);
    res.status(500).sendFile(verifyInvalidPath); // Send invalid page on any db error
  }
});
// ========================
// Resend verification
// ========================
app.post("/resend-verification", async (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: "Email required" });

  const users = readJSON(USERS_FILE);
  const foundUser = users.find(u => u.email === email);
  if (!foundUser) return res.status(404).json({ message: "User not found" });

  const token = crypto.randomBytes(20).toString("hex");
  const tokens = readTokens();
  tokens[token] = { email, createdAt: new Date().toISOString() };
  writeTokens(tokens);

  const verifyLink = `http://localhost:${PORT}/verify/${token}`;
  await sendEmail(email, "Verify your ThothMind account",
    `Hi ${foundUser.nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
  );

  res.json({ message: "Verification email resent. Check your inbox." });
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
    // 1. Find the user in the database
    const userResult = await query(
      `SELECT * FROM users WHERE email = $1`,
      [email]
    );
    
    const foundUser = userResult.rows[0];

    // 2. Check if user exists
    if (!foundUser) {
      return res.status(400).json({ message: "User not found" });
    }

    // 3. Check if they are verified
    if (!foundUser.verified) {
      return res.status(400).json({ message: "Email not verified. Check your inbox." });
    }

    // 4. Check their password
    const match = await bcrypt.compare(password, foundUser.passwordhash);
    if (!match) {
      return res.status(400).json({ message: "Incorrect password" });
    }

    // 5. SUCCESS! Send back their data
    res.json({
      nickname: foundUser.nickname,
      trialUsed: foundUser.trialused,
      avatar: foundUser.avatar || null // 'avatar' column from your db
    });

  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: "Server error during login." });
  }
});
// ========================
// Free trial
// ========================
app.post("/trial", (req, res) => {
  const { email, nickname } = req.body;
  if (!email || !nickname) return res.status(400).json({ message: "Email and nickname required" });

  const users = readJSON(USERS_FILE);
  let user = users.find(u => u.email === email);

  if (!user) {
    user = { email, nickname, trialUsed: true, subscribed: false, verified: true };
    users.push(user);
  } else if (user.trialUsed) {
    return res.status(400).json({ message: "Free trial already used" });
  } else {
    user.trialUsed = true;
  }

  writeJSON(USERS_FILE, users);
  res.json({ ok: true, message: "Free trial started!", nickname: user.nickname });
});

/// ========================
// Receive questions (sends to admin queue)
// ========================
app.post("/api/question", async (req, res) => {
  const { question, email, subject } = req.body;

  if (!email || !question) {
    return res.status(400).json({ ok: false, error: "Missing email or question" });
  }

  const users = readJSON(USERS_FILE);
  const foundUser = users.find(u => u.email === email);
  if (!foundUser) return res.status(404).json({ ok: false, error: "User not found" });
  if (!foundUser.verified) {
    return res.status(403).json({ ok: false, error: "Please verify your email." });
  }

  // 1. Create a unique ID for this question
  const questionId = crypto.randomUUID();
  const newQuestion = {
    id: questionId,
    studentEmail: email,
    studentNickname: foundUser.nickname,
    subject: subject,
    questionText: question,
    status: "pending", // <-- New status
    time: new Date().toISOString()
  };

  // 2. Save the question to our new "database"
  const allQuestions = readJSON(PENDING_QUESTIONS_FILE);
  allQuestions.push(newQuestion);
  writeJSON(PENDING_QUESTIONS_FILE, allQuestions);
  
  // 3. (Optional) Send a simple email to yourself to let you know
  sendEmail(process.env.FROM_EMAIL, "New ThothMind Question", `A new question is in the queue. Go to your admin dashboard to review it.`);

  // 4. Respond to the student in the chat
  res.json({ ok: true, message: "Question received! A tutor is reviewing it now and will send a Meet link to this chat if it is accepted." });
});

// ========================
// ADMIN: Get all pending questions
// ========================
app.get("/api/get-pending-questions", (req, res) => {
    const allQuestions = readJSON(PENDING_QUESTIONS_FILE);
    const pending = allQuestions.filter(q => q.status === 'pending');
    res.json(pending.reverse()); // Show newest first
});

// ========================
// ADMIN: Accept or Reject a question
// ========================
app.get("/api/handle-question", (req, res) => {
  const { id, action } = req.query; // action is 'accept' or 'reject'

  if (!id || !action) {
    return res.status(400).json({ message: "Missing ID or action." });
  }

  const allQuestions = readJSON(PENDING_QUESTIONS_FILE);
  const questionIndex = allQuestions.findIndex(q => q.id === id);

  if (questionIndex === -1) {
    return res.status(404).json({ message: "Question not found." });
  }
  
  // Update the status
  allQuestions[questionIndex].status = (action === 'accept') ? 'accepted' : 'rejected';
  writeJSON(PENDING_QUESTIONS_FILE, allQuestions);

  // Send back the correct response
  if (allQuestions[questionIndex].status === 'accepted') {
    // If you accepted, send back the Meet link
    res.json({ 
      message: "accepted", 
      meetLink: process.env.GOOGLE_MEET_LINK 
    });
  } else {
    // If you rejected, just send a simple message
    res.json({ 
      message: "rejected", 
      meetLink: null 
    });
  }
}); // This is the end of your route

// ========================
// STUDENT: Check for a reply
// ========================
app.get("/api/check-for-reply", (req, res) => {
  const { email } = req.query;
  if (!email) {
    return res.status(400).json({ message: "No email provided." });
  }

  const allQuestions = readJSON(PENDING_QUESTIONS_FILE);
  // Find a question for this user that is 'accepted' or 'rejected'
  const replyIndex = allQuestions.findIndex(q => 
      q.studentEmail === email && 
      (q.status === 'accepted' || q.status === 'rejected')
  );

  if (replyIndex === -1) {
    // No reply yet
    return res.json({});
  }

  const repliedQuestion = allQuestions[replyIndex];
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
    replyMessage = `We're sorry, your question about "${repliedQuestion.subject}" was not accepted at this time. Please try rephrasing or ask a different question.`;
  }
  
  // IMPORTANT: We've delivered this message. Change status so we don't send it again.
  allQuestions[replyIndex].status = "delivered";
  writeJSON(PENDING_QUESTIONS_FILE, allQuestions);

  // Send the reply message to the student
  res.json({ message: replyMessage });
});

// ========================
// AI Chat Route
// ========================
app.post("/api/ai", async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ ok: false, error: "Missing message" });

  let reply;
  try { reply = await queryAI(message); }
  catch (err) { console.error("AI Error:", err); reply = `🤖 ThothMind AI: I received your message.`; }

  const chatData = readJSON(CHAT_FILE);
  chatData.push({ kind: 'you', text: message, time: new Date().toISOString() });
  chatData.push({ kind: 'system', text: reply, time: new Date().toISOString() });
  writeJSON(CHAT_FILE, chatData);

  res.json({ ok: true, reply });
});

// ========================
// Fetch chat history
// ========================
app.get("/api/chatHistory", (req, res) => {
  const chatData = readJSON(CHAT_FILE);
  res.json({ ok: true, chat: chatData });
});

// ========================
// Delete chat data
// ========================
app.post("/api/deleteChats", (req, res) => {
  try {
    if (fs.existsSync(CHAT_FILE)) fs.writeFileSync(CHAT_FILE, "[]");
    console.log("🧹 Chat history cleared.");
    res.json({ ok: true, message: "Chat cleared" });
  } catch (err) {
    console.error("❌ Error clearing chat:", err);
    res.status(500).json({ ok: false, error: "Failed to clear chat" });
  }
});

// ========================
// Start Server
// ========================
app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));
