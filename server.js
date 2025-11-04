// ========================
// 1️⃣ Imports & Config
// ========================
require("dotenv").config();
const express = require("express");
const fs = require("fs");
const path = require("path");
const sgMail = require("@sendgrid/mail");
const bcrypt = require("bcryptjs");

// ========================
// 2️⃣ Configurations
// ========================
const app = express();
const PORT = process.env.PORT || 5000;
const publicPath = path.join(__dirname, "public");
const USERS_FILE = path.join(publicPath, "users.json");
const LOG_FILE = path.join(publicPath, "questions.log");
const CHAT_FILE = path.join(publicPath, "chat.json");

// Setup SendGrid
sgMail.setApiKey(process.env.SENDGRID_API_KEY);

// Setup OpenAI
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;

if (OPENAI_API_KEY) {
  console.log("✅ OpenAI API ready");
} else {
  console.log("❌ OPENAI_API_KEY not found! AI will use fallback.");
}

// ========================
// 3️⃣ Middleware
// ========================
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(publicPath, { index: false }));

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

async function sendEmail(to, subject, text) {
  try {
    await sgMail.send({
      to,
      from: process.env.FROM_EMAIL,
      subject,
      text,
    });
    console.log("✅ Email sent to", to);
  } catch (err) {
    console.error("❌ Error sending email:", err);
  }
}

// AI query function using OpenAI only
async function queryAI(text) {
  // If OpenAI key exists, try it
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

  // Fallback mode (free, local)
  const lower = text.toLowerCase();
  if (lower.includes("hello") || lower.includes("hi")) return "Hello! 👋 I'm ThothMind AI (offline mode). Ask me anything about learning!";
  if (lower.includes("help")) return "I can give study tips, explain concepts, or provide guidance. (Offline mode)";
  return "🤖 ThothMind AI (offline) here! I can't access OpenAI right now, but I can give guidance or study tips.";
}


// ========================
// 5️⃣ Routes
// ========================

// Landing page
app.get("/", (req, res) => {
  res.sendFile(path.join(publicPath, "home.html"));
});

// Main chat page
app.get("/index.html", (req, res) => {
  res.sendFile(path.join(publicPath, "index.html"));
});

// ========================
// Registration
// ========================
app.post("/register", async (req, res) => {
  const { email, nickname, password } = req.body;
  if (!email || !nickname || !password)
    return res.status(400).json({ message: "Email, nickname & password required" });

  const users = readJSON(USERS_FILE);
  if (users.find(u => u.email === email))
    return res.status(400).json({ message: "Email already registered" });

  const hashed = await bcrypt.hash(password, 10);
  const user = { email, nickname, passwordHash: hashed, trialUsed: false, subscribed: false };
  users.push(user);
  writeJSON(USERS_FILE, users);

  await sendEmail(email, "Welcome to ThothMind!", `Hi ${nickname}, thank you for registering!`);
  res.json({ message: "Registration successful!", nickname });
});

// ========================
// Login
// ========================
app.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ message: "Email & password required" });

  const users = readJSON(USERS_FILE);
  const user = users.find(u => u.email === email);
  if (!user) return res.status(400).json({ message: "User not found" });

  const match = await bcrypt.compare(password, user.passwordHash);
  if (!match) return res.status(400).json({ message: "Incorrect password" });

  res.json({ nickname: user.nickname, trialUsed: user.trialUsed });
});

// ========================
// Free trial
// ========================
app.post("/trial", (req, res) => {
  const { email, nickname } = req.body;
  if (!email || !nickname)
    return res.status(400).json({ message: "Email and nickname required" });

  const users = readJSON(USERS_FILE);
  let user = users.find(u => u.email === email);

  if (!user) {
    user = { email, nickname, trialUsed: true, subscribed: false };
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
// Receive questions
// ========================
app.post("/api/question", async (req, res) => {
  const { question, email, subject } = req.body;
  if (!email || !question)
    return res.status(400).json({ ok: false, error: "Missing email or question" });

  const users = readJSON(USERS_FILE);
  const user = users.find(u => u.email === email);
  if (!user) return res.status(404).json({ ok: false, error: "User not found" });

  const record = { question, email, subject, time: new Date().toISOString() };
  fs.appendFileSync(LOG_FILE, JSON.stringify(record) + "\n");

  await sendEmail(
    process.env.FROM_EMAIL,
    "New Question Received",
    `Question from ${email} (Subject: ${subject}): ${question}\nTime: ${record.time}`
  );

  res.json({ ok: true, message: "Question received" });
});

// ========================
// AI Chat Route
// ========================
app.post("/api/ai", async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ ok: false, error: "Missing message" });

  let reply;
  try {
    reply = await queryAI(message);
  } catch (err) {
    console.error("AI Error:", err);
    reply = `🤖 ThothMind AI: I received your message "${message}". I'm here to help you learn!`;
  }

  // Save AI chat persistently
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
    if (fs.existsSync(CHAT_FILE)) {
      fs.writeFileSync(CHAT_FILE, "[]"); // clear all chat messages
      console.log("🧹 Chat history cleared.");
    }
    res.json({ ok: true, message: "Chat cleared" });
  } catch (err) {
    console.error("❌ Error clearing chat:", err);
    res.status(500).json({ ok: false, error: "Failed to clear chat" });
  }
});

// ========================
// Start Server
// ========================
app.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});
