import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { execFile, exec } from 'child_process';
import JSZip from 'jszip';
import {
  DEFAULT_REFERENCE_METRICS,
  analyzeReferencePdf,
  processPdfBuffer,
  mergePdfBuffers,
} from './src/pdfEngine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const OUTPUT_DIR = process.env.BOT_OUTPUT_DIR
  ? path.resolve(process.env.BOT_OUTPUT_DIR)
  : path.join(__dirname, 'HASIL_RAPI');
const INITIAL_PORT = Number(process.env.PORT || 3847);
const AUTO_OPEN = process.argv.includes('--open');

// In-memory store for recent processed batches & mass-print jobs (keeps last 5 to bound RAM)
const batches = new Map();
const printJobs = new Map();

function saveBatch(batchData) {
  const id = crypto.randomBytes(6).toString('hex');
  batches.set(id, { ...batchData, createdAt: Date.now() });
  if (batches.size > 5) {
    const oldestKey = batches.keys().next().value;
    batches.delete(oldestKey);
  }
  return id;
}

function savePrintJob(jobData) {
  const id = crypto.randomBytes(6).toString('hex');
  printJobs.set(id, { ...jobData, createdAt: Date.now() });
  if (printJobs.size > 5) {
    const oldestKey = printJobs.keys().next().value;
    printJobs.delete(oldestKey);
  }
  return id;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

function sendJson(res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 300 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Ukuran upload terlalu besar (maks 300 MB per batch).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Format request JSON tidak valid.'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeFilename(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_').trim();
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(urlObj.pathname);

    // 1. Default info endpoint
    if (req.method === 'GET' && pathname === '/api/info') {
      return sendJson(res, 200, {
        ok: true,
        requireReference: true,
        outputDir: OUTPUT_DIR,
      });
    }

    // 2. Custom reference ("Pedoman") PDF upload
    if (req.method === 'POST' && pathname === '/api/reference') {
      const body = await readJsonBody(req);
      if (!body?.base64) {
        return sendJson(res, 400, { ok: false, error: 'File contoh PDF tidak ditemukan.' });
      }
      const pdfBuf = Buffer.from(body.base64, 'base64');
      const metrics = await analyzeReferencePdf(pdfBuf);
      metrics.referenceFile = body.fileName || 'Contoh_Pedoman.pdf';
      return sendJson(res, 200, { ok: true, metrics });
    }

    // 3. Batch / Multi-file / 1-Class PDF processing
    if (req.method === 'POST' && pathname === '/api/process') {
      const body = await readJsonBody(req);
      const files = Array.isArray(body?.files) ? body.files : [];
      if (files.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'Belum ada file PDF yang dipilih.' });
      }

      if (!body?.metrics || !body.metrics.referenceFile) {
        return sendJson(res, 400, {
          ok: false,
          error: 'File contoh pedoman wajib dimasukkan terlebih dahulu di Langkah 1.',
        });
      }

      const activeMetrics = {
        ...DEFAULT_REFERENCE_METRICS,
        ...body.metrics,
      };
      if (body.targetPages && Number(body.targetPages) >= 1) {
        activeMetrics.targetPages = Number(body.targetPages);
      }

      const startTime = Date.now();
      const processedFiles = [];
      const allSplitStudents = [];

      let totalOrigPages = 0;
      let totalFinalPages = 0;
      let totalStudents = 0;
      let totalCompacted = 0;
      let totalUnchanged = 0;

      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const origBytes = Buffer.from(f.base64, 'base64');
        const result = await processPdfBuffer(origBytes, {
          metrics: activeMetrics,
          splitStudents: true,
        });

        totalOrigPages += result.originalPages;
        totalFinalPages += result.finalPages;
        totalStudents += result.studentCount;
        totalCompacted += result.compactedCount;
        totalUnchanged += result.unchangedCount;

        const cleanName = sanitizeFilename(f.fileName || `File_${i + 1}.pdf`);
        processedFiles.push({
          fileIndex: i,
          fileName: cleanName,
          originalBytes: origBytes,
          outputBytes: Buffer.from(result.outputBytes),
          originalPages: result.originalPages,
          finalPages: result.finalPages,
          studentCount: result.studentCount,
          compactedCount: result.compactedCount,
          unchangedCount: result.unchangedCount,
          students: result.students,
          individualFiles: result.individualFiles,
        });

        if (result.studentCount > 1 && result.individualFiles.length > 0) {
          for (const ind of result.individualFiles) {
            allSplitStudents.push({
              fileName: ind.fileName,
              studentName: ind.studentName,
              nis: ind.nis,
              bytes: Buffer.from(ind.bytes),
            });
          }
        } else {
          const st = result.students[0];
          allSplitStudents.push({
            fileName: cleanName,
            studentName: st?.studentName || cleanName,
            nis: st?.nis || '',
            bytes: Buffer.from(result.outputBytes),
          });
        }
      }

      const batchId = saveBatch({
        metrics: activeMetrics,
        files: processedFiles,
        allSplitStudents,
      });

      const elapsedMs = Date.now() - startTime;

      return sendJson(res, 200, {
        ok: true,
        batchId,
        elapsedMs,
        summary: {
          fileCount: processedFiles.length,
          totalStudents,
          totalCompacted,
          totalUnchanged,
          totalOrigPages,
          totalFinalPages,
          targetPages: activeMetrics.targetPages,
          hasMultiStudentFile: processedFiles.some(pf => pf.studentCount > 1),
        },
        files: processedFiles.map(pf => ({
          fileIndex: pf.fileIndex,
          fileName: pf.fileName,
          originalPages: pf.originalPages,
          finalPages: pf.finalPages,
          studentCount: pf.studentCount,
          compactedCount: pf.compactedCount,
          unchangedCount: pf.unchangedCount,
          students: pf.students,
        })),
      });
    }

    // 4. Serve original or fixed PDF for preview / individual download
    const fileMatch = pathname.match(/^\/api\/batch\/([a-f0-9]+)\/file\/(\d+)\/(original|fixed)$/);
    if (req.method === 'GET' && fileMatch) {
      const [, batchId, idxStr, variant] = fileMatch;
      const batch = batches.get(batchId);
      if (!batch) return sendJson(res, 404, { ok: false, error: 'Sesi batch tidak ditemukan.' });

      const pf = batch.files[Number(idxStr)];
      if (!pf) return sendJson(res, 404, { ok: false, error: 'File tidak ditemukan.' });

      const buf = variant === 'original' ? pf.originalBytes : pf.outputBytes;
      const dl = urlObj.searchParams.get('download') === '1';
      const outName = variant === 'original' ? `ASLI_${pf.fileName}` : pf.fileName;

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': buf.length,
        'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="${encodeURIComponent(outName)}"`,
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    // 5. Serve individual student PDF from a multi-student class PDF
    const studentMatch = pathname.match(/^\/api\/batch\/([a-f0-9]+)\/file\/(\d+)\/student\/(\d+)$/);
    if (req.method === 'GET' && studentMatch) {
      const [, batchId, fileIdxStr, stIdxStr] = studentMatch;
      const batch = batches.get(batchId);
      if (!batch) return sendJson(res, 404, { ok: false, error: 'Sesi batch tidak ditemukan.' });
      const pf = batch.files[Number(fileIdxStr)];
      if (!pf) return sendJson(res, 404, { ok: false, error: 'File tidak ditemukan.' });

      const ind = pf.individualFiles[Number(stIdxStr)];
      const buf = ind ? Buffer.from(ind.bytes) : pf.outputBytes;
      const outName = ind ? ind.fileName : pf.fileName;
      const dl = urlObj.searchParams.get('download') === '1';

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': buf.length,
        'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="${encodeURIComponent(outName)}"`,
      });
      return res.end(buf);
    }

    // 6. Download all as ZIP (mode=files preserves input file grouping; mode=students outputs 1 PDF per student)
    const zipMatch = pathname.match(/^\/api\/batch\/([a-f0-9]+)\/download-zip$/);
    if (req.method === 'GET' && zipMatch) {
      const batch = batches.get(zipMatch[1]);
      if (!batch) return sendJson(res, 404, { ok: false, error: 'Sesi batch tidak ditemukan.' });

      const mode = urlObj.searchParams.get('mode') || 'files';
      const zip = new JSZip();
      const usedNames = new Set();

      const items =
        mode === 'students'
          ? batch.allSplitStudents.map((s, idx) => ({
              name: s.fileName || `${String(idx + 1).padStart(2, '0')}_Rapor.pdf`,
              bytes: s.bytes,
            }))
          : batch.files.map(f => ({ name: f.fileName, bytes: f.outputBytes }));

      for (const it of items) {
        let finalName = sanitizeFilename(it.name);
        if (!finalName.toLowerCase().endsWith('.pdf')) finalName += '.pdf';
        if (usedNames.has(finalName.toLowerCase())) {
          const base = finalName.slice(0, -4);
          let c = 2;
          while (usedNames.has(`${base}_${c}.pdf`.toLowerCase())) c++;
          finalName = `${base}_${c}.pdf`;
        }
        usedNames.add(finalName.toLowerCase());
        zip.file(finalName, it.bytes);
      }

      const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
      const zipName =
        mode === 'students' ? 'Rapor_Rapi_Per_Siswa.zip' : 'Rapor_Rapi_Batch.zip';

      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': zipBuf.length,
        'Content-Disposition': `attachment; filename="${zipName}"`,
      });
      return res.end(zipBuf);
    }

    // 7. Download or inline-print combined 1-class print-ready PDF (supports filter=all|odd|even & reverse=1)
    const mergeMatch = pathname.match(/^\/api\/batch\/([a-f0-9]+)\/download-merged$/);
    if (req.method === 'GET' && mergeMatch) {
      const batch = batches.get(mergeMatch[1]);
      if (!batch) return sendJson(res, 404, { ok: false, error: 'Sesi batch tidak ditemukan.' });

      const filter = urlObj.searchParams.get('filter') || 'all';
      const reverse = urlObj.searchParams.get('reverse') === '1';
      const inline = urlObj.searchParams.get('inline') === '1';

      const mergedBytes = await mergePdfBuffers(
        batch.files.map(f => f.outputBytes),
        { filter, reverse }
      );
      const buf = Buffer.from(mergedBytes);

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': buf.length,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="Rapor_Gabungan_1_Kelas_Siap_Cetak.pdf"`,
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    // 7B. Dedicated Mass-Print endpoint (merge arbitrary uploaded PDFs directly for 1-click print!)
    if (req.method === 'POST' && pathname === '/api/print-batch') {
      const body = await readJsonBody(req);
      const files = Array.isArray(body?.files) ? body.files : [];
      if (files.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'Belum ada file PDF yang dipilih untuk dicetak.' });
      }

      const buffers = [];
      let totalPages = 0;
      const fileSummaries = [];

      const { PDFDocument } = await import('pdf-lib');
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const buf = Buffer.from(f.base64, 'base64');
        const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
        const pc = doc.getPageCount();
        totalPages += pc;
        buffers.push(buf);
        fileSummaries.push({
          fileName: sanitizeFilename(f.fileName || `File_${i + 1}.pdf`),
          pages: pc,
        });
      }

      const printId = savePrintJob({ buffers, fileSummaries, totalPages });
      return sendJson(res, 200, {
        ok: true,
        printId,
        fileCount: buffers.length,
        totalPages,
        files: fileSummaries,
      });
    }

    const printPdfMatch = pathname.match(/^\/api\/print-batch\/([a-f0-9]+)\/pdf$/);
    if (req.method === 'GET' && printPdfMatch) {
      const job = printJobs.get(printPdfMatch[1]);
      if (!job) return sendJson(res, 404, { ok: false, error: 'Sesi print massal tidak ditemukan.' });

      const filter = urlObj.searchParams.get('filter') || 'all';
      const reverse = urlObj.searchParams.get('reverse') === '1';
      const download = urlObj.searchParams.get('download') === '1';

      const mergedBytes = await mergePdfBuffers(job.buffers, { filter, reverse });
      const buf = Buffer.from(mergedBytes);

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': buf.length,
        'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="Print_Massal_Rapor.pdf"`,
        'Cache-Control': 'no-store',
      });
      return res.end(buf);
    }

    // 8. Save directly to local workspace folder HASIL_RAPI
    const saveFolderMatch = pathname.match(/^\/api\/batch\/([a-f0-9]+)\/save-folder$/);
    if (req.method === 'POST' && saveFolderMatch) {
      const batch = batches.get(saveFolderMatch[1]);
      if (!batch) return sendJson(res, 404, { ok: false, error: 'Sesi batch tidak ditemukan.' });

      const body = await readJsonBody(req).catch(() => ({}));
      const mode = body?.mode || 'auto';

      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      const savedFiles = [];

      for (const pf of batch.files) {
        const destPath = path.join(OUTPUT_DIR, sanitizeFilename(pf.fileName));
        fs.writeFileSync(destPath, pf.outputBytes);
        savedFiles.push(destPath);

        if ((mode === 'students' || mode === 'auto') && pf.studentCount > 1 && pf.individualFiles.length > 0) {
          const subFolder = path.join(
            OUTPUT_DIR,
            sanitizeFilename(pf.fileName.replace(/\.pdf$/i, '')) + '_PER_SISWA'
          );
          fs.mkdirSync(subFolder, { recursive: true });
          for (const ind of pf.individualFiles) {
            const stPath = path.join(subFolder, sanitizeFilename(ind.fileName));
            fs.writeFileSync(stPath, Buffer.from(ind.bytes));
            savedFiles.push(stPath);
          }
        }
      }

      return sendJson(res, 200, {
        ok: true,
        outputDir: OUTPUT_DIR,
        savedCount: savedFiles.length,
      });
    }

    // 9. Open HASIL_RAPI in Windows Explorer
    if (req.method === 'POST' && pathname === '/api/open-folder') {
      fs.mkdirSync(OUTPUT_DIR, { recursive: true });
      if (process.platform === 'win32') {
        execFile('explorer.exe', [OUTPUT_DIR]);
      }
      return sendJson(res, 200, { ok: true, outputDir: OUTPUT_DIR });
    }

    // 10. Serve local pdfjs-dist vendor files for 100% offline visual PDF preview
    if (req.method === 'GET' && (pathname === '/vendor/pdf.mjs' || pathname === '/vendor/pdf.worker.mjs')) {
      const fileName = path.basename(pathname);
      const localVendor = path.join(PUBLIC_DIR, 'vendor', fileName);
      const nodeModVendor = path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', fileName);
      const p = fs.existsSync(localVendor) ? localVendor : nodeModVendor;
      const buf = fs.readFileSync(p);
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      return res.end(buf);
    }

    // 11. Serve static frontend assets from ./public
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }

    const ext = path.extname(safePath).toLowerCase();
    const content = fs.readFileSync(safePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
    });
    return res.end(content);
  } catch (err) {
    console.error('Server error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Terjadi kesalahan server.' });
  }
});

function startServer(port, attempt = 0) {
  server.once('error', err => {
    if (err.code === 'EADDRINUSE' && attempt < 15) {
      startServer(port + 1, attempt + 1);
    } else {
      console.error('Gagal menjalankan server:', err.message);
      process.exit(1);
    }
  });

  server.listen(port, '127.0.0.1', () => {
    const url = `http://localhost:${port}`;
    console.log('====================================================');
    console.log('  BOT RAPIKAN PDF PRO (100% ORI PERSIS - PORTABLE)');
    console.log(`  Buka di Browser: ${url}`);
    console.log(`  Folder Output  : ${OUTPUT_DIR}`);
    console.log('====================================================');
    if (AUTO_OPEN && process.platform === 'win32') {
      exec(`start "" "${url}"`);
    }
  });
}

startServer(INITIAL_PORT);
