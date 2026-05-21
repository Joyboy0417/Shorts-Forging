const express = require("express");
const axios   = require("axios");
const { v4: uuidv4 } = require("uuid");
const db      = require("../db/schema");
const auth    = require("../middleware/auth");
const router  = express.Router();

// ── YouTube OAuth ─────────────────────────────────────────────────────────────

router.get("/youtube/connect", auth, (req, res) => {
  const params = new URLSearchParams({
    client_id:     process.env.YOUTUBE_CLIENT_ID,
    redirect_uri:  process.env.YOUTUBE_REDIRECT_URI,
    response_type: "code",
    scope:         "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
    access_type:   "offline",
    prompt:        "consent",
    state:         req.user.id,
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

router.get("/youtube/callback", async (req, res) => {
  const { code, state: userId } = req.query;
  if (!code || !userId) return res.status(400).send("Missing code or state");

  try {
    const { data: tokens } = await axios.post("https://oauth2.googleapis.com/token", {
      code, client_id: process.env.YOUTUBE_CLIENT_ID, client_secret: process.env.YOUTUBE_CLIENT_SECRET,
      redirect_uri: process.env.YOUTUBE_REDIRECT_URI, grant_type: "authorization_code",
    });

    const { data: profile } = await axios.get("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { Authorization: `Bearer ${tokens.access_token}` }
    });
    const channel = profile.items?.[0];
    const handle  = channel?.snippet?.title || "YouTube";

    db.prepare(`INSERT INTO social_accounts (id, user_id, platform, platform_id, handle, access_token, refresh_token, expires_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id, platform) DO UPDATE SET
      access_token=excluded.access_token, refresh_token=excluded.refresh_token,
      expires_at=excluded.expires_at, handle=excluded.handle`
    ).run(uuidv4(), userId, "youtube", channel?.id || userId, handle,
      tokens.access_token, tokens.refresh_token,
      new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    );

    res.send(`<script>window.opener?.postMessage({type:'oauth_success',platform:'youtube',handle:'${handle}'},'*');window.close();</script>`);
  } catch (err) {
    console.error("YouTube OAuth error:", err.response?.data || err.message);
    res.status(500).send("OAuth failed: " + err.message);
  }
});

// ── TikTok OAuth ──────────────────────────────────────────────────────────────

router.get("/tiktok/connect", auth, (req, res) => {
  const params = new URLSearchParams({
    client_key:    process.env.TIKTOK_CLIENT_KEY,
    redirect_uri:  process.env.TIKTOK_REDIRECT_URI,
    response_type: "code",
    scope:         "user.info.basic,video.upload",
    state:         req.user.id,
  });
  res.redirect(`https://www.tiktok.com/v2/auth/authorize/?${params}`);
});

router.get("/tiktok/callback", async (req, res) => {
  const { code, state: userId } = req.query;
  if (!code) return res.status(400).send("Missing code");

  try {
    const { data: tokens } = await axios.post("https://open.tiktokapis.com/v2/oauth/token/", {
      client_key: process.env.TIKTOK_CLIENT_KEY, client_secret: process.env.TIKTOK_CLIENT_SECRET,
      code, grant_type: "authorization_code", redirect_uri: process.env.TIKTOK_REDIRECT_URI,
    });

    db.prepare(`INSERT INTO social_accounts (id, user_id, platform, platform_id, handle, access_token, refresh_token, expires_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id, platform) DO UPDATE SET
      access_token=excluded.access_token, refresh_token=excluded.refresh_token, expires_at=excluded.expires_at`
    ).run(uuidv4(), userId, "tiktok", tokens.open_id, "@tiktok_user",
      tokens.access_token, tokens.refresh_token,
      new Date(Date.now() + tokens.expires_in * 1000).toISOString()
    );

    res.send(`<script>window.opener?.postMessage({type:'oauth_success',platform:'tiktok',handle:'TikTok'},'*');window.close();</script>`);
  } catch (err) {
    console.error("TikTok OAuth error:", err.response?.data || err.message);
    res.status(500).send("OAuth failed: " + err.message);
  }
});

// ── POST /api/social/publish — publish to a platform ─────────────────────────
router.post("/publish", auth, async (req, res) => {
  const { projectId, platform, caption, scheduleAt } = req.body;
  if (!projectId || !platform) return res.status(400).json({ error: "projectId and platform required" });

  const project = db.prepare("SELECT * FROM projects WHERE id=? AND user_id=?").get(projectId, req.user.id);
  if (!project) return res.status(404).json({ error: "Project not found" });
  if (!project.final_video_url) return res.status(400).json({ error: "No final video — stitch clips first" });

  const account = db.prepare("SELECT * FROM social_accounts WHERE user_id=? AND platform=?").get(req.user.id, platform);
  if (!account) return res.status(400).json({ error: `${platform} account not connected` });

  const jobId = uuidv4();
  db.prepare("INSERT INTO publish_jobs (id, project_id, user_id, platform, scheduled_at) VALUES (?,?,?,?,?)")
    .run(jobId, projectId, req.user.id, platform, scheduleAt || null);

  // Fire-and-forget upload
  uploadToPlatform(jobId, platform, account, project, caption).catch(err => {
    db.prepare("UPDATE publish_jobs SET status='failed', error=? WHERE id=?").run(err.message, jobId);
  });

  res.json({ success: true, jobId, status: "pending" });
});

async function uploadToPlatform(jobId, platform, account, project, caption) {
  const videoUrl = project.final_video_url;

  if (platform === "youtube") {
    // YouTube resumable upload
    const { data: init } = await axios.post(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      { snippet: { title: project.title, description: caption || "", categoryId: "22" },
        status: { privacyStatus: "public", selfDeclaredMadeForKids: false } },
      { headers: { Authorization: `Bearer ${account.access_token}`, "Content-Type": "application/json",
          "X-Upload-Content-Type": "video/mp4" } }
    );
    const uploadUrl = init.headers?.location || init.data;

    // Download video then stream to YouTube
    const videoData = await axios({ url: videoUrl.startsWith("http") ? videoUrl : `http://localhost:${process.env.PORT||3001}${videoUrl}`,
      method: "GET", responseType: "arraybuffer" });

    const { data: ytVideo } = await axios.put(uploadUrl, videoData.data, {
      headers: { "Content-Type": "video/mp4", "Content-Length": videoData.data.byteLength }
    });

    db.prepare("UPDATE publish_jobs SET status='success', platform_video_id=?, published_at=datetime('now') WHERE id=?")
      .run(ytVideo.id, jobId);
    db.prepare("UPDATE projects SET status='published' WHERE id=?").run(project.id);
  } else if (platform === "tiktok") {
    // TikTok video upload (URL-based)
    const { data } = await axios.post("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      post_info: { title: caption || project.title, privacy_level: "PUBLIC_TO_EVERYONE", disable_duet: false, disable_comment: false, disable_stitch: false },
      source_info: { source: "PULL_FROM_URL", video_url: videoUrl }
    }, { headers: { Authorization: `Bearer ${account.access_token}`, "Content-Type": "application/json" } });

    db.prepare("UPDATE publish_jobs SET status='success', platform_video_id=?, published_at=datetime('now') WHERE id=?")
      .run(data.data?.publish_id || "tiktok_upload", jobId);
  }
}

// GET /api/social/publish-status/:jobId
router.get("/publish-status/:jobId", auth, (req, res) => {
  const job = db.prepare("SELECT * FROM publish_jobs WHERE id=? AND user_id=?").get(req.params.jobId, req.user.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  res.json(job);
});

// GET /api/social/connections
router.get("/connections", auth, (req, res) => {
  const accounts = db.prepare("SELECT platform, handle, created_at FROM social_accounts WHERE user_id=?").all(req.user.id);
  res.json({ accounts });
});

// DELETE /api/social/:platform/disconnect
router.delete("/:platform/disconnect", auth, (req, res) => {
  db.prepare("DELETE FROM social_accounts WHERE user_id=? AND platform=?").run(req.user.id, req.params.platform);
  res.json({ success: true });
});

module.exports = router;
