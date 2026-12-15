import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_REFERENCE_METRICS,
  analyzeReferencePdf,
  processPdfBuffer,
  mergePdfBuffers,
} from './src/pdfEngine.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INPUT_DIR = process.env.BOT_INPUT_DIR
  ? path.resolve(process.env.BOT_INPUT_DIR)
  : path.join(__dirname, 'INPUT_PDF');
const OUTPUT_DIR = process.env.BOT_OUTPUT_DIR
  ? path.resolve(process.env.BOT_OUTPUT_DIR)
  : path.join(__dirname, 'HASIL_RAPI');
const DEFAULT_REF = path.join(__dirname, '01_Rapor_AISYA WILFA YASHARO.pdf');

fs.mkdirSync(INPUT_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

let metrics = { ...DEFAULT_REFERENCE_METRICS };
if (fs.existsSync(DEFAULT_REF)) {
  metrics = await analyzeReferencePdf(fs.readFileSync(DEFAULT_REF));
}

// Find input PDFs from INPUT_PDF/ (or fallback to root workspace PDFs if INPUT_PDF is empty)
let sourceDir = INPUT_DIR;
let pdfFiles = fs
  .readdirSync(INPUT_DIR)
  .filter(f => f.toLowerCase().endsWith('.pdf'))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

if (pdfFiles.length === 0) {
  sourceDir = __dirname;
  pdfFiles = fs
    .readdirSync(__dirname)
    .filter(f => f.toLowerCase().endsWith('.pdf'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

if (pdfFiles.length === 0) {
  console.log('Belum ada file PDF di folder INPUT_PDF maupun folder utama.');
  process.exit(0);
}

console.log(`Memproses ${pdfFiles.length} file PDF dari: ${sourceDir}`);
console.log(`Target halaman per siswa: ${metrics.targetPages} halaman\n`);

const allOutputs = [];
let totalStudents = 0;
let totalCompacted = 0;

for (const fileName of pdfFiles) {
  const fullPath = path.join(sourceDir, fileName);
  const raw = fs.readFileSync(fullPath);
  const res = await processPdfBuffer(raw, { metrics, splitStudents: true });

  const outPath = path.join(OUTPUT_DIR, fileName);
  fs.writeFileSync(outPath, res.outputBytes);
  allOutputs.push(res.outputBytes);

  totalStudents += res.studentCount;
  totalCompacted += res.compactedCount;

  console.log(
    `[OK] ${fileName} | Siswa: ${res.studentCount} | Halaman: ${res.originalPages} -> ${res.finalPages} | Dirapikan: ${res.compactedCount}`
  );

  // If 1 file contains an entire class (multiple students), also export split individual files
  if (res.studentCount > 1 && res.individualFiles.length > 0) {
    const subDir = path.join(OUTPUT_DIR, fileName.replace(/\.pdf$/i, '') + '_PER_SISWA');
    fs.mkdirSync(subDir, { recursive: true });
    for (const ind of res.individualFiles) {
      fs.writeFileSync(path.join(subDir, ind.fileName), ind.bytes);
    }
    console.log(`     -> Dipecah otomatis per siswa ke: ${subDir}`);
  }
}

if (allOutputs.length > 1) {
  const merged = await mergePdfBuffers(allOutputs);
  const mergedPath = path.join(OUTPUT_DIR, '_GABUNGAN_1_KELAS_SIAP_CETAK.pdf');
  fs.writeFileSync(mergedPath, merged);
  console.log(`\n[BONUS] File gabungan siap print bolak-balik: ${mergedPath}`);
}

console.log(`\nSelesai! Total ${totalStudents} siswa (${totalCompacted} dirapikan) tersimpan di: ${OUTPUT_DIR}`);
