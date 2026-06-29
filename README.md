# YTDL — YouTube Downloader

A sleek, aurora-themed YouTube/media downloader powered by **yt-dlp** + **ffmpeg**, with a beautiful glassmorphism UI.

## Features

- 🎬 **Video formats:** MP4, WebM, MKV, AVI, MOV
- 🎵 **Audio formats:** MP3, AAC, FLAC, WAV, OPUS, M4A, OGG
- 📊 **Video quality:** Best, 4K, 1440p, 1080p, 720p, 480p, 360p, 240p
- 🔊 **Audio quality:** 320/256/192/128/96/64 kbps
- 🌐 **500+ sites** supported by yt-dlp
- 📱 Fully responsive (mobile-friendly)
- ⚡ Real-time download progress via SSE
- 🎨 Animated aurora background

---

## Deployment Options

> ⚠️ **Important:** Vercel and Netlify do NOT support long-running processes (file downloads, ffmpeg). Use one of the options below.

---

### Option 1: Railway (Recommended — easiest)

1. Push this repo to GitHub
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub
3. Select your repo → Railway auto-detects the Dockerfile
4. Done! Railway gives you a URL like `ytdl.up.railway.app`
5. Add your custom domain in Railway → Settings → Custom Domains

**Cost:** ~$5/month (Starter plan)

---

### Option 2: Render.com

1. Push to GitHub
2. Go to [render.com](https://render.com) → New → Web Service
3. Connect your repo
4. Render detects `render.yaml` automatically
5. Deploy → Add custom domain in Render dashboard

**Cost:** Free tier available (slower cold starts), $7/month for always-on

---

### Option 3: VPS (DigitalOcean, Hetzner, Vultr, etc.)

```bash
# On your server (Ubuntu 22.04+)

# Install Docker
curl -fsSL https://get.docker.com | sh

# Clone your repo
git clone https://github.com/YOU/ytdl-app.git
cd ytdl-app

# Build & run
docker build -t ytdl-app .
docker run -d -p 3000:3000 --name ytdl ytdl-app

# Optional: Nginx reverse proxy for your domain
# See nginx config below
```

**Nginx config** (`/etc/nginx/sites-available/ytdl`):
```nginx
server {
    listen 80;
    server_name ytdl.yourdomain.com;

    # Required for large file downloads
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    client_max_body_size 0;

    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_cache_bypass $http_upgrade;
        # SSE support
        proxy_buffering off;
        proxy_cache off;
    }
}
```

Then get SSL: `certbot --nginx -d ytdl.yourdomain.com`

---

### Option 4: Coolify (Self-hosted PaaS)

1. Install Coolify on your VPS: `curl -fsSL https://cdn.coollabs.io/coolify/install.sh | bash`
2. Add your repo as a Dockerfile-based service
3. Set port to 3000
4. Add custom domain in Coolify UI

---

## Cloudflare Domain Setup

1. Get your deployment URL (e.g. `ytdl-app.up.railway.app`)
2. Go to Cloudflare → DNS → Add Record:
   ```
   Type:  CNAME
   Name:  ytdl          (or whatever subdomain you want)
   Target: ytdl-app.up.railway.app
   Proxy: ✅ (orange cloud — optional, but adds DDoS protection)
   ```
3. Your downloader is live at `ytdl.yourdomain.com`

> ⚠️ If using Cloudflare proxy (orange cloud), go to **Speed → Optimization** and disable "Rocket Loader". Also set **SSL/TLS → Full (strict)**.

---

## Local Development

```bash
# Prerequisites: Node 18+, yt-dlp, ffmpeg installed on PATH

npm install
npm run dev   # nodemon with auto-reload
# OR
npm start

# Open http://localhost:3000
```

**Install yt-dlp locally:**
```bash
# macOS
brew install yt-dlp

# Linux
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp

# Windows
winget install yt-dlp
```

**Install ffmpeg locally:**
```bash
# macOS
brew install ffmpeg

# Linux
sudo apt install ffmpeg

# Windows
winget install ffmpeg
```

---

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `YTDLP_PATH` | `yt-dlp` | Custom path to yt-dlp binary |
| `FFMPEG_PATH` | `ffmpeg` | Custom path to ffmpeg binary |

---

## How It Works

1. User pastes a URL and clicks **Fetch** → `/api/info` returns video metadata
2. User selects type + format + quality
3. User clicks **Download** → `/api/download-stream` starts yt-dlp, streams SSE progress
4. When complete, a pickup token is returned and the browser auto-downloads via `/api/pickup/:token`
5. Temp files are cleaned up after download or after 5 minutes

---

## Stack

- **Backend:** Node.js + Express (zero-config, runs anywhere with Docker)
- **Downloader:** yt-dlp (500+ sites)
- **Processing:** ffmpeg (format conversion, audio extraction)
- **Frontend:** Vanilla HTML/CSS/JS (no framework, instant load)
- **Deployment:** Docker (Railway / Render / VPS / Coolify)
