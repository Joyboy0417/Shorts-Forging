const express  = require("express");
const bcrypt   = require("bcryptjs");
const jwt      = require("jsonwebtoken");
const { v4: uuidv4 } = require("uuid");
const db       = require("../db/schema");
const router   = express.Router();

const sign = (user) =>
  jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    process.env.JWT_SECRET || "dev_secret",
    { expiresIn: "30d" }
  );

// POST /api/auth/register
router.post("/register", async (req, res) => {
  const { email, name, password } = req.body;
  if (!email || !name || !password)
    return res.status(400).json({ error: "email, name, and password required" });
  if (password.length < 6)
    return res.status(400).json({ error: "Password must be at least 6 characters" });

  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) return res.status(409).json({ error: "Email already registered" });

  const hashed = await bcrypt.hash(password, 10);
  const id = uuidv4();
  db.prepare("INSERT INTO users (id, email, name, password) VALUES (?, ?, ?, ?)").run(id, email, name, hashed);

  const user = db.prepare("SELECT id, email, name, avatar, created_at FROM users WHERE id = ?").get(id);
  res.status(201).json({ token: sign(user), user });
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password)
    return res.status(400).json({ error: "email and password required" });

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user) return res.status(401).json({ error: "Invalid email or password" });

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ error: "Invalid email or password" });

  const { password: _, ...safe } = user;
  res.json({ token: sign(safe), user: safe });
});

// GET /api/auth/me
router.get("/me", require("../middleware/auth"), (req, res) => {
  const user = db.prepare("SELECT id, email, name, avatar, created_at FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  const socials = db.prepare("SELECT platform, handle FROM social_accounts WHERE user_id = ?").all(req.user.id);
  res.json({ user, socials });
});

module.exports = router;
