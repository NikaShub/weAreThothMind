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
dotenv.config();

// ========================
// 2️⃣ Configurations
// ========================
const app = express();
const PORT = process.env.PORT || 5000;
const publicPath = path.join(process.cwd(), "public");
const USERS_FILE = path.join(publicPath, "users.json");
const LOG_FILE = path.join(publicPath, "questions.log");
const CHAT_FILE = path.join(publicPath, "chat.json");
const VERIFICATION_FILE = path.join(publicPath, "verificationTokens.json");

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

  const verifyLink = `http://localhost:${PORT}/verify/${token}`;
  await sendEmail(email, "Verify your ThothMind account",
    `Hi ${nickname},\n\nClick this link to verify your email (valid 1 hour):\n${verifyLink}`
  );

  res.json({ message: "Registration successful! Check your email to verify.", nickname });
});

// ========================
// Email verification endpoint
// ========================
app.get("/verify/:token", (req, res) => {
  const token = req.params.token;
  const tokens = readTokens();
  const record = tokens[token];

  if (!record) return res.redirect('/verify.html?error=1');

  const createdAt = new Date(record.createdAt);
  const now = new Date();
  if ((now - createdAt) / 1000 / 60 > 60) {
    delete tokens[token];
    writeTokens(tokens);
    return res.redirect('/verify.html?error=1');
  }

  const email = record.email;
  const users = readJSON(USERS_FILE);
  const foundUser = users.find(u => u.email === email);
  if (!foundUser) return res.redirect('/verify.html?error=1');

  foundUser.verified = true;
  writeJSON(USERS_FILE, users);
  delete tokens[token];
  writeTokens(tokens);

  res.redirect('/verify.html?verified=1');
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
// Login
// ========================
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: "Email & password required" });

  const users = readJSON(USERS_FILE);
  const foundUser = users.find(u => u.email === email);
  if (!foundUser) return res.status(400).json({ message: "User not found" });
  if (!foundUser.verified) return res.status(400).json({ message: "Email not verified. Check your inbox." });

  const match = await bcrypt.compare(password, foundUser.passwordHash);
  if (!match) return res.status(400).json({ message: "Incorrect password" });

  res.json({ nickname: foundUser.nickname, trialUsed: foundUser.trialUsed });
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

// ========================
// Receive questions (with optional image)
// ========================
app.post("/api/question", async (req, res) => {
  const { question, email, subject, image } = req.body;

  if (!email || (!question && !image)) {
    return res.status(400).json({ ok: false, error: "Missing email or question/image" });
  }

  const users = readJSON(USERS_FILE);
  const foundUser = users.find(u => u.email === email);
  if (!foundUser) return res.status(404).json({ ok: false, error: "User not found" });

  let record = {
    email,
    subject,
    question: question || '',
    time: new Date().toISOString()
  };

  // ===== Handle image upload + email attachment =====
  if (image) {
    const matches = image.match(/^data:(image\/\w+);base64,(.+)$/);
    if (matches) {
      const mime = matches[1];
      const data = matches[2];
      const ext = mime.split('/')[1];
      const filename = `${Date.now()}.${ext}`;
      const savePath = path.join(publicPath, 'uploads');
      if (!fs.existsSync(savePath)) fs.mkdirSync(savePath);
      const filePath = path.join(savePath, filename);
      fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
      record.image = filename;

      await sgMail.send({
        to: process.env.FROM_EMAIL,
        from: process.env.FROM_EMAIL,
        subject: `New Question Received (Subject: ${subject})`,
        text: `Question from ${email}: ${question || '[image attached]'}\nTime: ${record.time}`,
        attachments: [
          {
            content: data,
            filename: filename,
            type: mime,
            disposition: "attachment"
          }
        ]
      });
    }
  } else {
    await sendEmail(process.env.FROM_EMAIL, `New Question Received (Subject: ${subject})`,
      `Question from ${email}: ${question || '[image attached]'}\nTime: ${record.time}`
    );
  }

  fs.appendFileSync(LOG_FILE, JSON.stringify(record) + "\n");
  res.json({ ok: true, message: "Question received" });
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
