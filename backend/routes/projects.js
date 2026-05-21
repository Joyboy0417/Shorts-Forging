const express = require("express");
const { v4: uuidv4 } = require("uuid");
const db      = require("../db/schema");
const auth    = require("../middleware/auth");
const router  = express.Router();

router.use(auth);

// GET /api/projects — list user's projects
router.get("/", (req, res) => {
  const projects = db.prepare(`
    SELECT p.*, 
      (SELECT COUNT(*) FROM clips WHERE project_id = p.id AND status = 'succeeded') as clips_ready,
      (SELECT COUNT(*) FROM clips WHERE project_id = p.id) as clips_total
    FROM projects p WHERE p.user_id = ? ORDER BY p.created_at DESC
  `).all(req.user.id);
  res.json({ projects });
});

// GET /api/projects/:id
router.get("/:id", (req, res) => {
  const p = db.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);
  if (!p) return res.status(404).json({ error: "Project not found" });
  const clips = db.prepare("SELECT * FROM clips WHERE project_id = ? ORDER BY scene_index").all(p.id);
  // Parse JSON fields
  ["script","storyboard","captions","hashtags"].forEach(f => { try{ if(p[f]) p[f]=JSON.parse(p[f]); }catch(_){} });
  res.json({ project: p, clips });
});

// POST /api/projects — create project
router.post("/", (req, res) => {
  const { title, idea, style, size } = req.body;
  if (!title) return res.status(400).json({ error: "title required" });
  const id = uuidv4();
  db.prepare("INSERT INTO projects (id, user_id, title, idea, style, size) VALUES (?,?,?,?,?,?)").run(id, req.user.id, title, idea||"", style||"", size||"shorts");
  res.status(201).json({ project: db.prepare("SELECT * FROM projects WHERE id=?").get(id) });
});

// PATCH /api/projects/:id — update project
router.patch("/:id", (req, res) => {
  const p = db.prepare("SELECT id FROM projects WHERE id=? AND user_id=?").get(req.params.id, req.user.id);
  if (!p) return res.status(404).json({ error: "Project not found" });

  const allowed = ["title","style","size","status","script","storyboard","captions","hashtags","narration","voiceover_url","final_video_url","thumbnail_url"];
  const updates = [];
  const vals = [];
  allowed.forEach(f => {
    if (req.body[f] !== undefined) {
      updates.push(`${f} = ?`);
      vals.push(typeof req.body[f] === "object" ? JSON.stringify(req.body[f]) : req.body[f]);
    }
  });
  if (!updates.length) return res.status(400).json({ error: "Nothing to update" });
  updates.push("updated_at = datetime('now')");
  vals.push(req.params.id);
  db.prepare(`UPDATE projects SET ${updates.join(", ")} WHERE id = ?`).run(...vals);
  res.json({ success: true });
});

// DELETE /api/projects/:id
router.delete("/:id", (req, res) => {
  db.prepare("DELETE FROM projects WHERE id=? AND user_id=?").run(req.params.id, req.user.id);
  res.json({ success: true });
});

module.exports = router;
