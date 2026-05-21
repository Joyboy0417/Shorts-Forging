require("dotenv").config();
const express      = require("express");
const cors         = require("cors");
const helmet       = require("helmet");
const rateLimit    = require("express-rate-limit");
const axios        = require("axios");
const fs           = require("fs");
const path         = require("path");
const os           = require("os");
const { v4: uuidv4 } = require("uuid");
const ffmpeg       = require("fluent-ffmpeg");
const Anthropic    = require("@anthropic-ai/sdk");
const db           = require("./db/schema");

const app       = express();
const PORT      = process.env.PORT || 3001;
const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// ── Output dir for stitched videos / voiceovers ───────────────────────────────
const OUTPUT_DIR = path.join(__dirname, "outputs");
if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({ origin: process.env.FRONTEND_URL || "*", credentials: true }));
app.use(express.json({ limit: "20mb" }));
app.use("/outputs", express.static(OUTPUT_DIR));

const limiter = rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false });
app.use("/api/", limiter);

// ── Routers ───────────────────────────────────────────────────────────────────
app.use("/api/auth",     require("./routes/auth"));
app.use("/api/projects", require("./routes/projects"));
app.use("/api/social",   require("./routes/social"));

// ── In-memory clip/render stores ──────────────────────────────────────────────
const clipJobs   = new Map();
const renderJobs = new Map();

// ── Helpers ───────────────────────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms));

function runwayHeaders() {
  return {
    Authorization: `Bearer ${process.env.RUNWAY_API_KEY}`,
    "Content-Type": "application/json",
    "X-Runway-Version": "2024-11-06",
  };
}

function resolveRatio(size) {
  return { shorts:"720:1280", reels:"720:1280", landscape:"1280:720", square:"1080:1080", portrait:"1080:1920" }[size] || "720:1280";
}

async function downloadFile(url, ext = "mp4") {
  const tmp = path.join(os.tmpdir(), `sf_${uuidv4()}.${ext}`);
  const response = await axios({ url, method: "GET", responseType: "stream" });
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(tmp);
    response.data.pipe(ws);
    ws.on("finish", () => resolve(tmp));
    ws.on("error", reject);
  });
}

// ── Health ────────────────────────────────────────────────────────────────────
app.get("/health", (req, res) => res.json({
  status: "ok",
  anthropic:  !!process.env.ANTHROPIC_API_KEY,
  runway:     !!process.env.RUNWAY_API_KEY,
  elevenlabs: !!process.env.ELEVENLABS_API_KEY,
  stability:  !!process.env.STABILITY_API_KEY,
}));

// ── 1. Generate script + storyboard ──────────────────────────────────────────
app.post("/api/generate-script", async (req, res) => {
  const { idea, format, style, outputs, sourceUrl, youtubeUrl } = req.body;
  if (!idea && !sourceUrl && !youtubeUrl)
    return res.status(400).json({ error: "Provide an idea, URL, or YouTube link." });

  let userContent = idea || "";
  if (sourceUrl)  userContent = `Source URL: ${sourceUrl}\n${idea || ""}`;
  if (youtubeUrl) userContent = `YouTube video: ${youtubeUrl}\n${idea || ""}`;

  try {
    const msg = await anthropic.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1500,
      system: `You are ShortForge AI, an expert short-form video content creator.
Return ONLY a JSON object (no markdown, no backticks) with:
- "title": string
- "duration": string
- "style": string
- "script": [{tag, text}] — HOOK/SCENE N/CTA
- "narration": string — natural TTS narration, no stage directions
- "storyboard": [{scene, visual_desc, visual_prompt, duration}] — visual_prompt is a cinematic Runway Gen-4 prompt
- "captions": [{time, text}]
- "hashtags": [string]
- "titles": [string] — 3 options`,
      messages: [{ role: "user", content:
        `Idea: ${userContent}\nFormat: ${format||"Short 9:16"}\nStyle: ${style||"Brainrot"}\nGenerate: ${(outputs||[]).join(", ")}` }],
    });
    const raw   = msg.content.map(b => b.text||"").join("");
    const clean = raw.replace(/```json|```/g,"").trim();
    res.json({ success: true, data: JSON.parse(clean) });
  } catch (err) {
    console.error("Script error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ── 2. Generate thumbnail with Stability AI ──────────────────────────────────
app.post("/api/generate-thumbnail", async (req, res) => {
  const { prompt, style = "cinematic", projectId } = req.body;
  if (!prompt) return res.status(400).json({ error: "prompt required" });
  if (!process.env.STABILITY_API_KEY)
    return res.status(500).json({ error: "STABILITY_API_KEY not set" });

  const enhancedPrompt = `YouTube thumbnail, ${style}, eye-catching, bold text overlay space, high contrast: ${prompt}`;

  try {
    const response = await axios({
      method: "POST",
      url: "https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/text-to-image",
      headers: {
        Authorization: `Bearer ${process.env.STABILITY_API_KEY}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      data: {
        text_prompts: [
          { text: enhancedPrompt, weight: 1 },
          { text: "blurry, low quality, ugly, text, watermark", weight: -1 },
        ],
        cfg_scale: 7,
        height: 576,
        width: 1024,
        samples: 1,
        steps: 30,
      },
    });

    const b64   = response.data.artifacts[0].base64;
    const fname = `thumb_${uuidv4()}.png`;
    const fpath = path.join(OUTPUT_DIR, fname);
    fs.writeFileSync(fpath, Buffer.from(b64, "base64"));

    // Optionally save to project
    if (projectId) {
      db.prepare("UPDATE projects SET thumbnail_url=? WHERE id=?").run(`/outputs/${fname}`, projectId);
    }

    res.json({ success: true, url: `/outputs/${fname}`, filename: fname });
  } catch (err) {
    console.error("Stability error:", err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.message || err.message });
  }
});

// ── 3. Voiceover with ElevenLabs ─────────────────────────────────────────────
app.post("/api/generate-voiceover", async (req, res) => {
  const { text, voiceId, stability = 0.5, similarity_boost = 0.75, projectId } = req.body;
  if (!text) return res.status(400).json({ error: "text required" });
  if (!process.env.ELEVENLABS_API_KEY)
    return res.status(500).json({ error: "ELEVENLABS_API_KEY not set" });

  const vid = voiceId || process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";
  try {
    const response = await axios({
      method: "POST",
      url: `https://api.elevenlabs.io/v1/text-to-speech/${vid}`,
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
      data: { text, model_id: "eleven_multilingual_v2", voice_settings: { stability, similarity_boost } },
      responseType: "arraybuffer",
    });

    const fname = `vo_${uuidv4()}.mp3`;
    const fpath = path.join(OUTPUT_DIR, fname);
    fs.writeFileSync(fpath, response.data);

    if (projectId) {
      db.prepare("UPDATE projects SET voiceover_url=? WHERE id=?").run(`/outputs/${fname}`, projectId);
    }

    res.json({ success: true, url: `/outputs/${fname}` });
  } catch (err) {
    res.status(500).json({ error: err.response?.data?.detail?.message || err.message });
  }
});

// GET /api/voices
app.get("/api/voices", async (req, res) => {
  if (!process.env.ELEVENLABS_API_KEY) return res.status(500).json({ error: "ELEVENLABS_API_KEY not set" });
  try {
    const { data } = await axios.get("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY } });
    res.json({ voices: data.voices.map(v => ({ voice_id: v.voice_id, name: v.name, gender: v.labels?.gender||"", accent: v.labels?.accent||"" })) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── 4. Submit all scenes to Runway ───────────────────────────────────────────
app.post("/api/generate-all-scenes", async (req, res) => {
  const { storyboard, size = "shorts", duration = 5, projectId } = req.body;
  if (!storyboard?.length) return res.status(400).json({ error: "storyboard required" });
  if (!process.env.RUNWAY_API_KEY) return res.status(500).json({ error: "RUNWAY_API_KEY not set" });

  const jobId  = `job_${uuidv4()}`;
  const results = [];

  for (let i = 0; i < storyboard.length; i++) {
    const prompt = storyboard[i].visual_prompt || storyboard[i].visual_desc || `Scene ${i+1}`;
    try {
      const { data } = await axios.post(
        "https://api.dev.runwayml.com/v1/text_to_video",
        { model: "gen4_turbo", prompt_text: prompt, ratio: resolveRatio(size), duration: parseInt(duration) <= 5 ? 5 : 10 },
        { headers: runwayHeaders() }
      );
      const clipId = `clip_${uuidv4()}`;
      clipJobs.set(clipId, { clipId, taskId: data.id, jobId, sceneIndex: i, prompt, size, status: "pending", createdAt: new Date().toISOString() });

      // Persist to DB if projectId provided
      if (projectId) {
        db.prepare("INSERT INTO clips (id, project_id, scene_index, runway_task_id, status, prompt) VALUES (?,?,?,?,?,?)")
          .run(clipId, projectId, i, data.id, "pending", prompt);
      }

      results.push({ sceneIndex: i, clipId, taskId: data.id, status: "pending" });
      if (i < storyboard.length - 1) await sleep(500);
    } catch (err) {
      results.push({ sceneIndex: i, error: err.response?.data?.message || err.message });
    }
  }

  res.json({ success: true, jobId, clips: results });
});

// ── 5. Poll clip status ───────────────────────────────────────────────────────
app.get("/api/video-status/:clipId", async (req, res) => {
  const job = clipJobs.get(req.params.clipId);
  if (!job) {
    // Try DB
    const clip = db.prepare("SELECT * FROM clips WHERE id=?").get(req.params.clipId);
    if (!clip) return res.status(404).json({ error: "Clip not found" });
    return res.json({ clipId: clip.id, status: clip.status, progress: clip.progress, videoUrl: clip.video_url, error: clip.error });
  }
  if (job.status === "succeeded" || job.status === "failed") return res.json(job);

  try {
    const { data } = await axios.get(`https://api.dev.runwayml.com/v1/tasks/${job.taskId}`, { headers: runwayHeaders() });
    job.status   = data.status;
    job.progress = data.progress || 0;
    job.videoUrl = data.output?.[0] || null;
    job.error    = data.failure   || null;
    clipJobs.set(job.clipId, job);

    // Sync to DB
    db.prepare("UPDATE clips SET status=?, progress=?, video_url=?, error=? WHERE id=?")
      .run(job.status, job.progress, job.videoUrl, job.error, job.clipId);

    res.json(job);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── 6. Stitch clips + voiceover ───────────────────────────────────────────────
app.post("/api/stitch", async (req, res) => {
  const { clips, voiceoverUrl, title = "shortforge_output", projectId } = req.body;
  if (!clips?.length) return res.status(400).json({ error: "clips required" });

  const renderId = `render_${uuidv4()}`;
  renderJobs.set(renderId, { renderId, status: "processing", progress: 0, createdAt: new Date().toISOString() });
  res.json({ success: true, renderId });

  stitchAsync(renderId, clips, voiceoverUrl, title, projectId).catch(err => {
    const r = renderJobs.get(renderId) || {};
    renderJobs.set(renderId, { ...r, status: "failed", error: err.message });
  });
});

async function stitchAsync(renderId, clips, voiceoverUrl, title, projectId) {
  const update = patch => renderJobs.set(renderId, { ...renderJobs.get(renderId), ...patch });
  const tmpFiles = [];

  try {
    update({ progress: 5 });
    const localClips = [];

    for (let i = 0; i < clips.length; i++) {
      if (!clips[i].videoUrl) continue;
      update({ progress: 5 + Math.round((i / clips.length) * 40) });
      const local = await downloadFile(clips[i].videoUrl);
      tmpFiles.push(local);
      localClips.push(local);
    }

    if (!localClips.length) throw new Error("No valid clips");

    const concatList = path.join(os.tmpdir(), `concat_${renderId}.txt`);
    fs.writeFileSync(concatList, localClips.map(f => `file '${f}'`).join("\n"));
    tmpFiles.push(concatList);
    update({ progress: 50 });

    const safeName      = (title||"video").replace(/[^a-z0-9_-]/gi,"_").substring(0,40);
    const outputFilename = `${safeName}_${renderId.slice(7,15)}.mp4`;
    const outputPath     = path.join(OUTPUT_DIR, outputFilename);

    let localVo = null;
    if (voiceoverUrl) {
      const voPath = path.join(OUTPUT_DIR, path.basename(voiceoverUrl));
      if (fs.existsSync(voPath)) localVo = voPath;
    }

    await new Promise((resolve, reject) => {
      let cmd = ffmpeg().input(concatList).inputOptions(["-f concat", "-safe 0"]);
      if (localVo) {
        cmd = cmd.input(localVo).outputOptions(["-map 0:v:0", "-map 1:a:0", "-c:v copy", "-c:a aac", "-b:a 192k", "-shortest"]);
      } else {
        cmd = cmd.outputOptions(["-c:v copy", "-an"]);
      }
      cmd.output(outputPath)
        .on("progress", p => update({ progress: 55 + Math.round((p.percent||0) * 0.4) }))
        .on("end", resolve).on("error", reject).run();
    });

    const outputUrl = `/outputs/${outputFilename}`;
    update({ progress: 100, status: "succeeded", outputUrl, filename: outputFilename });

    if (projectId) {
      db.prepare("UPDATE projects SET final_video_url=?, status='ready', updated_at=datetime('now') WHERE id=?")
        .run(outputUrl, projectId);
    }
  } finally {
    tmpFiles.forEach(f => { try { fs.unlinkSync(f); } catch (_) {} });
  }
}

app.get("/api/stitch-status/:renderId", (req, res) => {
  const r = renderJobs.get(req.params.renderId);
  if (!r) return res.status(404).json({ error: "Render not found" });
  res.json(r);
});

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🎬 ShortForge v3 running → http://localhost:${PORT}`);
  console.log(`   Anthropic:   ${process.env.ANTHROPIC_API_KEY  ? "✓" : "✗ MISSING"}`);
  console.log(`   Runway:      ${process.env.RUNWAY_API_KEY     ? "✓" : "✗ MISSING"}`);
  console.log(`   ElevenLabs:  ${process.env.ELEVENLABS_API_KEY ? "✓" : "✗ MISSING"}`);
  console.log(`   Stability:   ${process.env.STABILITY_API_KEY  ? "✓" : "✗ MISSING"}\n`);
});
