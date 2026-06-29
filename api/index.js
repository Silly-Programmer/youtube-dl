const express = require('express');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cors = require('cors');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// ─── Log ring buffer ──────────────────────────────────────────────────────────
const logs = [];
function formatLogArg(arg) {
  if (typeof arg === 'string') return arg;
  try {
    const json = JSON.stringify(arg);
    return json === undefined ? String(arg) : json;
  } catch {
    return String(arg);
  }
}

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.map(formatLogArg).join(' ')}`;
  console.log(line);
  logs.push(line);
  if (logs.length > 300) logs.shift();
}



function cleanup(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { log('Cleanup failed', e.message); }
}

// ─── Binary resolution ────────────────────────────────────────────────────────
const IS_WIN = process.platform === 'win32';

function getBin(name) {
  if (name === 'yt-dlp') {
    if (process.env.YTDLP_PATH) return process.env.YTDLP_PATH;
    // winget, pip, scoop all install as yt-dlp.exe on Windows
    return IS_WIN ? 'yt-dlp.exe' : 'yt-dlp';
  }
  if (name === 'ffmpeg') {
    if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
    return IS_WIN ? 'ffmpeg.exe' : 'ffmpeg';
  }
  return name;
}

function resolveCommandPath(bin) {
  if (!bin) return bin;
  if (path.isAbsolute(bin) && fs.existsSync(bin)) return bin;

  const cmd = IS_WIN ? `where "${bin}"` : `command -v "${bin}"`;
  try {
    const resolved = execSync(cmd, { timeout: 8000, windowsHide: true })
      .toString()
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)[0];
    return resolved || bin;
  } catch {
    return bin;
  }
}

function getFfmpegLocation() {
  return resolveCommandPath(getBin('ffmpeg'));
}

function spawnSafe(bin, args) {
  const resolved = resolveCommandPath(bin);
  log('spawn:', resolved, args.join(' '));
  return spawn(resolved, args, { windowsHide: true });
}

function checkBin(bin) {
  const flag = bin.includes('ffmpeg') ? '-version' : '--version';
  try {
    return execSync(
      IS_WIN ? `"${bin}" ${flag}` : `${bin} ${flag}`,
      { timeout: 8000, windowsHide: true }
    ).toString().split('\n')[0].trim();
  } catch (e) {
    throw new Error(`${bin} not found or not working: ${e.message}`);
  }
}

// ─── Format lists ─────────────────────────────────────────────────────────────
const VIDEO_FORMATS = ['mp4', 'webm', 'mkv'];
const AUDIO_FORMATS = ['mp3', 'aac', 'flac', 'wav', 'opus', 'm4a', 'ogg'];
const VIDEO_QUALITY = ['best', '2160', '1440', '1080', '720', '480', '360', '240'];
const AUDIO_QUALITY = ['320', '256', '192', '128', '96', '64'];

function sanitizeFilename(name) {
  return (name || 'download').replace(/[^\w\s\-\.()[\]]/g, '').trim().slice(0, 200) || 'download';
}

function getMediaAvailability(info) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const hasVideo = formats.some(f => f.vcodec && f.vcodec !== 'none');
  const hasAudio = formats.some(f => f.acodec && f.acodec !== 'none');
  const videoExts = new Set(
    formats
      .filter(f => f.vcodec && f.vcodec !== 'none')
      .map(f => String(f.ext || '').toLowerCase())
  );
  const audioExts = new Set(
    formats
      .filter(f => f.acodec && f.acodec !== 'none' && (!f.vcodec || f.vcodec === 'none'))
      .map(f => String(f.ext || '').toLowerCase())
  );
  const videoHeights = [...new Set(
    formats
      .filter(f => f.vcodec && f.vcodec !== 'none' && Number(f.height))
      .map(f => Number(f.height))
  )].sort((a, b) => a - b);
  const maxHeight = videoHeights[videoHeights.length - 1] || 0;

  return {
    video: {
      formats: VIDEO_FORMATS.filter(fmt => {
        if (!hasVideo) return false;
        if (fmt === 'mkv') return true;
        if (fmt === 'mp4') return videoExts.has('mp4');
        if (fmt === 'webm') return videoExts.has('webm') && audioExts.has('webm');
        return false;
      }),
      qualities: VIDEO_QUALITY.filter(q =>
        q === 'best' || (maxHeight >= Number(q) && videoHeights.some(h => h <= Number(q)))
      ),
      maxHeight: maxHeight || null,
    },
    audio: {
      formats: hasAudio ? AUDIO_FORMATS : [],
      qualities: hasAudio ? AUDIO_QUALITY : [],
    },
  };
}

// ─── Build yt-dlp args ────────────────────────────────────────────────────────
function buildArgs(tmpDir, { type, format, quality }) {
  const ffmpeg = getFfmpegLocation();

  // Use a safe output template — avoid special chars that break Windows paths
  const outTpl = path.join(tmpDir, '%(title).100B.%(ext)s');

  const args = [
    '--no-playlist',
    '--ffmpeg-location', ffmpeg,
    '--progress',
    '--newline',
    '--no-part',           // write direct, not .part files (avoids Windows rename issues)
    '-o', outTpl,
  ];

  if (type === 'audio') {
    const fmt = AUDIO_FORMATS.includes(format) ? format : 'mp3';
    const q = AUDIO_QUALITY.includes(quality) ? quality : '192';
    args.push('-x', '--audio-format', fmt, '--audio-quality', q + 'k');

  } else {
    const fmt = VIDEO_FORMATS.includes(format) ? format : 'mp4';
    const q = VIDEO_QUALITY.includes(quality) ? quality : 'best';
    const height = q === 'best' ? '' : `[height<=${q}]`;

    if (fmt === 'mkv') {
      args.push('-f', q === 'best' ? 'bestvideo+bestaudio/best' : `bestvideo${height}+bestaudio/best${height}`);
    } else if (fmt === 'webm') {
      args.push('-f',
        `bestvideo${height}[ext=webm]+bestaudio[ext=webm]/` +
        `bestvideo${height}[ext=webm]+bestaudio/` +
        `best${height}[ext=webm]`
      );
    } else {
      args.push('-f',
        `bestvideo${height}[ext=mp4]+bestaudio[ext=m4a]/` +
        `bestvideo${height}[ext=mp4]+bestaudio/` +
        `best${height}[ext=mp4]`
      );
    }
    args.push('--merge-output-format', fmt, '--remux-video', fmt);
  }

  return args;
}

function chooseOutputFile(files, { type, format }) {
  const visible = files.filter(f => !f.startsWith('.') && !f.endsWith('.part'));
  if (!visible.length) return null;

  const expected = (type === 'audio'
    ? (AUDIO_FORMATS.includes(format) ? format : 'mp3')
    : (VIDEO_FORMATS.includes(format) ? format : 'mp4')).toLowerCase();

  const matching = visible.filter(f => path.extname(f).slice(1).toLowerCase() === expected);
  const finalOutputs = matching.filter(f => !/\.f\d+\./i.test(f));

  if (finalOutputs.length) return finalOutputs[0];
  if (type === 'audio' && matching.length) return matching[0];
  return null;
}

// ─── Token store ──────────────────────────────────────────────────────────────
const pendingDownloads = new Map();

function scheduleCleanup(token, tmpDir, ms = 10 * 60 * 1000) {
  setTimeout(() => {
    const p = pendingDownloads.get(token);
    if (p) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
      pendingDownloads.delete(token);
      log('Auto-cleaned token:', token);
    }
  }, ms);
}

// ─── /api/health ──────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => {
  let ytdlpOk = false, ytdlpVer = 'not found';
  let ffmpegOk = false, ffmpegVer = 'not found';

  try { ytdlpVer = checkBin(getBin('yt-dlp')); ytdlpOk = true; } catch (e) { ytdlpVer = e.message; }
  try { ffmpegVer = checkBin(getBin('ffmpeg')); ffmpegOk = true; } catch (e) { ffmpegVer = e.message; }

  log('Health:', { ytdlpOk, ytdlpVer, ffmpegOk, ffmpegVer });

  res.json({
    status: ytdlpOk && ffmpegOk ? 'ok' : 'degraded',
    platform: process.platform,
    node: process.version,
    ytdlp: { ok: ytdlpOk, version: ytdlpVer, bin: getBin('yt-dlp') },
    ffmpeg: { ok: ffmpegOk, version: ffmpegVer, bin: getBin('ffmpeg') },
  });
});

// ─── /api/logs ────────────────────────────────────────────────────────────────
app.get('/api/logs', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.send(logs.join('\n'));
});

// ─── /api/info ────────────────────────────────────────────────────────────────
app.post('/api/info', (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  log('INFO:', url);

  const ytdlp = getBin('yt-dlp');
  const args = ['--dump-json', '--no-playlist', url];

  let stdout = '', stderr = '';
  let proc;

  try {
    proc = spawnSafe(ytdlp, args);
  } catch (e) {
    log('INFO spawn failed:', e.message);
    return res.status(500).json({ error: `Cannot start yt-dlp: ${e.message}` });
  }

  proc.on('error', err => {
    log('INFO proc error:', err.message);
    if (!res.headersSent)
      res.status(500).json({ error: `yt-dlp spawn error: ${err.message}. Is yt-dlp on PATH?` });
  });

  proc.stdout.on('data', d => { stdout += d.toString(); });
  proc.stderr.on('data', d => { stderr += d.toString(); log('INFO stderr:', d.toString().trim()); });

  proc.on('close', code => {
    log('INFO exit:', code);
    if (code !== 0) {
      return res.status(400).json({
        error: 'Could not fetch video info.',
        detail: stderr.slice(-2000),
      });
    }
    try {
      const info = JSON.parse(stdout.trim().split('\n')[0]);
      res.json({
        title: info.title,
        thumbnail: info.thumbnail,
        duration: info.duration,
        uploader: info.uploader || info.channel,
        view_count: info.view_count,
        availability: getMediaAvailability(info),
      });
    } catch (e) {
      log('INFO JSON parse error:', e.message);
      res.status(500).json({ error: 'Failed to parse video info', detail: e.message });
    }
  });
});

// ─── /api/download-stream (SSE) ───────────────────────────────────────────────
app.post('/api/download-stream', (req, res) => {
  const { url, type, format, quality } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  log('DOWNLOAD:', { url, type, format, quality });

  // Verify binaries BEFORE setting SSE headers, so we can return a clean JSON error
  try {
    checkBin(getBin('yt-dlp'));
  } catch (e) {
    log('yt-dlp check failed:', e.message);
    return res.status(500).json({ error: `yt-dlp not found: ${e.message}` });
  }
  try {
    checkBin(getBin('ffmpeg'));
  } catch (e) {
    log('ffmpeg check failed:', e.message);
    return res.status(500).json({ error: `ffmpeg not found: ${e.message}` });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (data) => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch { }
  };

  let tmpDir;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytdl-'));
    log('tmpDir:', tmpDir);
  } catch (e) {
    send({ type: 'error', message: `Cannot create temp dir: ${e.message}` });
    return res.end();
  }

  const ytdlp = getBin('yt-dlp');
  const args = [...buildArgs(tmpDir, { type, format, quality }), url];

  send({ type: 'log', line: `Running: yt-dlp ${args.join(' ')}` });

  let proc;
  try {
    proc = spawnSafe(ytdlp, args);
  } catch (e) {
    log('Spawn error:', e.message);
    send({ type: 'error', message: `Failed to start yt-dlp: ${e.message}` });
    return res.end();
  }

  proc.on('error', err => {
    log('Process error:', err.message);
    send({ type: 'error', message: `yt-dlp process error: ${err.message}` });
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
    res.end();
  });

  let stderrBuf = '';
  let procClosed = false;

  proc.stdout.on('data', data => {
    const lines = data.toString().split('\n').filter(Boolean);
    for (const line of lines) {
      log('stdout:', line.trim());
      const pctMatch = line.match(/\[download\]\s+([\d.]+)%/);
      if (pctMatch) {
        send({ type: 'progress', percent: parseFloat(pctMatch[1]), line: line.trim() });
      } else if (/\[Merger\]|\[ffmpeg\]|\[ExtractAudio\]|\[VideoRemuxer\]/.test(line)) {
        send({ type: 'progress', percent: 97, line: 'Post-processing with ffmpeg…' });
      } else if (line.trim()) {
        send({ type: 'log', line: line.trim() });
      }
    }
  });

  proc.stderr.on('data', data => {
    const text = data.toString();
    stderrBuf += text;
    log('stderr:', text.trim());
    if (text.trim()) send({ type: 'log', line: `[stderr] ${text.trim()}` });
  });

  proc.on('close', (code, signal) => {
    procClosed = true;
    log(`Process closed — code: ${code}, signal: ${signal}`);

    if (code === null) {
      // Killed by signal — most common cause on Windows is ffmpeg not found
      const hint = stderrBuf.includes('ffmpeg') || stderrBuf.includes('Merger')
        ? 'yt-dlp was killed while trying to run ffmpeg. Make sure ffmpeg is installed and on PATH.'
        : `Process was killed (signal: ${signal}). This usually means ffmpeg is missing or PATH is wrong.`;
      send({ type: 'error', message: hint });
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
      return res.end();
    }

    if (code !== 0) {
      send({ type: 'error', message: `yt-dlp exited with code ${code}. See log lines above.` });
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
      return res.end();
    }

    // Success — find output file
    let files;
    try {
      files = fs.readdirSync(tmpDir).filter(f => !f.startsWith('.'));
    } catch (e) {
      send({ type: 'error', message: `Cannot read output dir: ${e.message}` });
      return res.end();
    }

    const filename = chooseOutputFile(files, { type, format });

    if (!filename) {
      const hasSplitVideo = files.some(f => /\.f\d+\./i.test(f));
      const message = hasSplitVideo
        ? 'Video and audio downloaded separately, but ffmpeg did not merge them. Check ffmpeg install/PATH and try again.'
        : 'yt-dlp succeeded but no matching output file was found. Try a different format.';
      send({ type: 'error', message });
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
      return res.end();
    }

    const token = crypto.randomUUID();
    pendingDownloads.set(token, { path: path.join(tmpDir, filename), filename, tmpDir });
    scheduleCleanup(token, tmpDir);

    log('Done — token:', token, 'file:', filename);
    send({ type: 'done', token, filename });
    res.end();
  });

  res.on('close', () => {
    if (!procClosed && !res.writableEnded) {
      log('Client disconnected before download finished');
      try { proc.kill(); } catch { }
    }
  });
});

// ─── /api/pickup/:token ───────────────────────────────────────────────────────
app.get('/api/pickup/:token', (req, res) => {
  const entry = pendingDownloads.get(req.params.token);
  if (!entry) {
    log('Pickup: not found:', req.params.token);
    return res.status(404).json({ error: 'File not found or expired (>10 min)' });
  }

  let stat;
  try { stat = fs.statSync(entry.path); } catch (e) {
    return res.status(500).json({ error: `File missing: ${e.message}` });
  }

  const safe = sanitizeFilename(entry.filename);
  log('Serving file:', entry.path, 'size:', stat.size);

  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safe)}`);
  res.setHeader('Content-Length', stat.size);
  res.setHeader('Content-Type', 'application/octet-stream');

  const stream = fs.createReadStream(entry.path);
  stream.pipe(res);
  stream.on('end', () => {
    try { fs.rmSync(entry.tmpDir, { recursive: true, force: true }); } catch { }
    pendingDownloads.delete(req.params.token);
  });
  stream.on('error', err => {
    log('Stream error:', err.message);
    try { fs.rmSync(entry.tmpDir, { recursive: true, force: true }); } catch { }
    pendingDownloads.delete(req.params.token);
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  log(`YT-DL running on http://localhost:${PORT}`);
  log('Platform:', process.platform, '| Node:', process.version);
  try { log('yt-dlp:', checkBin(getBin('yt-dlp'))); } catch (e) { log('yt-dlp NOT FOUND:', e.message); }
  try { log('ffmpeg:', checkBin(getBin('ffmpeg'))); } catch (e) { log('ffmpeg NOT FOUND:', e.message); }
});
