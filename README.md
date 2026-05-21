# ShortForge v3 — Full Production AI Video Studio

Generate viral YouTube Shorts, TikToks, and Reels from a single prompt.
Full stack: auth, projects, AI script, Runway video, ElevenLabs voiceover, FFmpeg stitch, YouTube/TikTok publish.

---

## Quick start (5 minutes)

### 1. Install dependencies

```bash
cd backend
npm install
```

> FFmpeg must be installed on your machine:
> - Mac: `brew install ffmpeg`
> - Ubuntu: `sudo apt install ffmpeg`
> - Windows: https://ffmpeg.org/download.html

### 2. Set up environment

```bash
cp .env.example .env
# Open .env and fill in your API keys (see table below)
```

| Key | Where to get it |
|-----|----------------|
| `JWT_SECRET` | Any long random string |
| `ANTHROPIC_API_KEY` | https://console.anthropic.com |
| `RUNWAY_API_KEY` | https://app.runwayml.com/settings/api-keys |
| `ELEVENLABS_API_KEY` | https://elevenlabs.io → Profile → API Key |
| `STABILITY_API_KEY` | https://platform.stability.ai/account/keys |
| `YOUTUBE_CLIENT_ID/SECRET` | https://console.cloud.google.com (optional) |
| `TIKTOK_CLIENT_KEY/SECRET` | https://developers.tiktok.com (optional) |

### 3. Start the backend

```bash
npm run dev       # development (auto-restart)
npm start         # production
```

Backend starts at **http://localhost:3001**

### 4. Open the frontend

```bash
# Option A — open directly in browser
open frontend/public/index.html

# Option B — serve it (avoids any CORS edge cases)
cd frontend/public && npx serve .
```

---

## Full workflow

```
Prompt / URL / YouTube
        ↓
  Claude writes script + storyboard + captions + hashtags
        ↓
  ElevenLabs generates voiceover MP3
        ↓
  Runway Gen-4 renders each scene as a video clip (polls until ready)
        ↓
  FFmpeg stitches clips + voiceover into one final MP4
        ↓
  Download  ──or──  Post to YouTube / TikTok
```

---

## Project structure

```
shortforge-v3/
├── backend/
│   ├── server.js                ← main Express app (all AI routes)
│   ├── package.json
│   ├── .env.example             ← copy to .env
│   ├── db/
│   │   └── schema.js            ← SQLite schema (auto-creates on first run)
│   ├── middleware/
│   │   └── auth.js              ← JWT auth middleware
│   ├── routes/
│   │   ├── auth.js              ← register / login / me
│   │   ├── projects.js          ← CRUD for saved projects
│   │   └── social.js            ← YouTube + TikTok OAuth + publish
│   ├── data/                    ← SQLite DB file (auto-created)
│   └── outputs/                 ← generated MP3/MP4 files (auto-created)
├── frontend/
│   └── public/
│       └── index.html           ← full UI (single file, zero build step)
├── vercel.json                  ← deploy to Vercel
├── railway.json                 ← deploy to Railway
└── README.md
```

---

## API reference

### Auth
| Method | Path | Body |
|--------|------|------|
| POST | `/api/auth/register` | `{email, name, password}` |
| POST | `/api/auth/login` | `{email, password}` |
| GET  | `/api/auth/me` | — (Bearer token) |

### Projects
| Method | Path | Notes |
|--------|------|-------|
| GET    | `/api/projects` | List all (auth) |
| POST   | `/api/projects` | Create (auth) |
| GET    | `/api/projects/:id` | Get with clips (auth) |
| PATCH  | `/api/projects/:id` | Update fields (auth) |
| DELETE | `/api/projects/:id` | Delete (auth) |

### AI generation
| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/generate-script` | Claude script + storyboard |
| POST | `/api/generate-voiceover` | ElevenLabs MP3 |
| GET  | `/api/voices` | List ElevenLabs voices |
| POST | `/api/generate-all-scenes` | Submit all scenes to Runway |
| GET  | `/api/video-status/:clipId` | Poll clip render |
| POST | `/api/stitch` | FFmpeg stitch → MP4 |
| GET  | `/api/stitch-status/:renderId` | Poll stitch job |
| POST | `/api/generate-thumbnail` | Stability AI image |

### Social
| Method | Path | Notes |
|--------|------|-------|
| GET  | `/api/social/youtube/connect` | Start YouTube OAuth |
| GET  | `/api/social/tiktok/connect` | Start TikTok OAuth |
| POST | `/api/social/publish` | Publish to platform |
| GET  | `/api/social/connections` | List connected accounts |
| DELETE | `/api/social/:platform/disconnect` | Disconnect |

---

## Deploy to Railway (recommended — always-on server, FFmpeg supported)

1. Push this folder to a GitHub repo
2. Go to https://railway.app → New Project → Deploy from GitHub
3. Add all `.env` variables in Railway's Variables tab
4. Railway auto-detects Node.js and runs `npm start`
5. Set `FRONTEND_URL` to your Railway domain

## Deploy to Vercel (frontend only — backend needs Railway or similar)

```bash
# Frontend
cd frontend/public
npx vercel --prod

# Backend must run on Railway, Render, or a VPS
# Update the SERVER URL in index.html to your backend URL
```

---

## Testing checklist

- [ ] `npm run dev` starts without errors
- [ ] `GET /health` returns `{"status":"ok"}`
- [ ] Register a user, get JWT token
- [ ] Generate a script from a prompt
- [ ] Generate voiceover (needs ELEVENLABS_API_KEY)
- [ ] Submit scenes to Runway (needs RUNWAY_API_KEY)
- [ ] Stitch clips (needs FFmpeg installed)
- [ ] Connect YouTube account (needs Google OAuth credentials)
