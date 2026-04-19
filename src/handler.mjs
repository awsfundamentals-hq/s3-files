import { readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

const MOUNT_PATH = process.env.MOUNT_PATH ?? '/mnt/s3files';
const BUCKET = process.env.BUCKET_NAME;
const FILE_SYSTEM_ID = process.env.FILE_SYSTEM_ID;
const REGION = process.env.AWS_REGION ?? 'us-east-1';
const BUCKET_URL = `https://s3.console.aws.amazon.com/s3/buckets/${BUCKET}?region=${REGION}`;

function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'EACCES') return [];
    throw err;
  }
  return entries.flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    try {
      const stat = statSync(full);
      return [{ path: relative(MOUNT_PATH, full), size: stat.size, mtime: stat.mtimeMs, mode: stat.mode }];
    } catch (err) {
      if (err.code === 'EACCES') return [];
      throw err;
    }
  });
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes}`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

function formatDate(ms) {
  const d = new Date(ms);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  return `${months[d.getUTCMonth()]} ${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function modeStr(mode) {
  const bits = [
    (mode >> 8) & 1, (mode >> 7) & 1, (mode >> 6) & 1,
    (mode >> 5) & 1, (mode >> 4) & 1, (mode >> 3) & 1,
    (mode >> 2) & 1, (mode >> 1) & 1,  mode       & 1,
  ];
  const chars = ['r','w','x'];
  return '-' + bits.map((b, i) => b ? chars[i % 3] : '-').join('');
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildHtml(files) {
  const sorted = [...files].sort((a, b) => b.mtime - a.mtime);
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);

  const rows = sorted.map((f) => `      <tr>
        <td class="p">${esc(modeStr(f.mode))}</td>
        <td class="o">s3files s3files</td>
        <td class="s">${esc(humanSize(f.size))}</td>
        <td class="d">${esc(formatDate(f.mtime))}</td>
        <td class="n">${esc(f.path)}</td>
      </tr>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>s3://${esc(BUCKET)}</title>
  <style>
    :root{--bg:#0d1117;--fg:#e6edf3;--blue:#58a6ff;--dim:#7d8590;--green:#3fb950;--yellow:#d29922;--orange:#ffa657}
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:var(--bg);color:var(--fg);font-family:'SF Mono','Cascadia Code','Fira Code',monospace;font-size:13px;line-height:1.7;padding:2rem}
    header{margin-bottom:1.5rem}
    .cmd{color:var(--blue);font-size:.95rem;margin-bottom:.3rem}
    .cmd .prompt{color:var(--dim)}
    .info{color:var(--dim);font-size:.8rem}
    .info strong{color:var(--orange)}
    .total{color:var(--dim);margin-bottom:.4rem;font-size:.85rem}
    table{border-collapse:collapse;width:100%}
    td{padding:1px 1.2rem 1px 0;white-space:nowrap;vertical-align:top}
    td:last-child{white-space:normal;word-break:break-all}
    tr:hover td{background:#161b22}
    .p,.o{color:var(--dim)}
    .s{color:var(--green);min-width:3.5rem;text-align:right;padding-right:1.8rem;font-variant-numeric:tabular-nums}
    .d{color:var(--yellow);min-width:10rem}
    .n{color:var(--fg)}
    a{color:var(--blue);text-decoration:none}a:hover{text-decoration:underline}
    footer{margin-top:2rem;padding-top:1rem;border-top:1px solid #21262d;color:var(--dim);font-size:.75rem}
  </style>
</head>
<body>
  <header>
    <p class="cmd"><span class="prompt">$ </span>ls -ltrah ${esc(MOUNT_PATH)}/</p>
    <p class="info">bucket: <strong><a href="${BUCKET_URL}" target="_blank" rel="noopener">${esc(BUCKET)}</a></strong> &nbsp;&middot;&nbsp; file system: <strong>${esc(FILE_SYSTEM_ID ?? 'n/a')}</strong> &nbsp;&middot;&nbsp; mount: <strong>${esc(MOUNT_PATH)}</strong></p>
  </header>
  <p class="total">total ${esc(humanSize(totalBytes))} &mdash; ${files.length} file${files.length !== 1 ? 's' : ''}</p>
  <table>
    <tbody>
${rows}
    </tbody>
  </table>
  <footer>POSIX file I/O via NFS mount &middot; file system: ${esc(FILE_SYSTEM_ID ?? 'n/a')} &middot; mount path: ${esc(MOUNT_PATH)}</footer>
</body>
</html>`;
}

export async function handler() {
  try {
    const files = walk(MOUNT_PATH);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: buildHtml(files),
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
      body: `<!DOCTYPE html><html><body><pre>Error: ${esc(err.message)}\n\n${esc(err.stack)}</pre></body></html>`,
    };
  }
}
