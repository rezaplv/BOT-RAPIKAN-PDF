import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORTABLE_DIR = path.join(__dirname, 'PORTABLE_BOT_RAPIKAN_PDF');
const RUNTIME_DIR = path.join(PORTABLE_DIR, 'runtime');
const APP_DIR = path.join(PORTABLE_DIR, 'app');
const INPUT_DIR = path.join(PORTABLE_DIR, 'INPUT_PDF');
const OUTPUT_DIR = path.join(PORTABLE_DIR, 'HASIL_RAPI');

function copyDirFiltered(src, dest, skipNames = new Set()) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirFiltered(s, d, skipNames);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

console.log('1. Menyiapkan folder PORTABLE_BOT_RAPIKAN_PDF...');
if (fs.existsSync(PORTABLE_DIR)) {
  fs.rmSync(PORTABLE_DIR, { recursive: true, force: true });
}
fs.mkdirSync(RUNTIME_DIR, { recursive: true });
fs.mkdirSync(APP_DIR, { recursive: true });
fs.mkdirSync(INPUT_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

console.log('2. Menyalin Node.js runtime portable (node.exe)...');
fs.copyFileSync(process.execPath, path.join(RUNTIME_DIR, 'node.exe'));

console.log('3. Menyalin kode aplikasi...');
fs.copyFileSync(path.join(__dirname, 'package.json'), path.join(APP_DIR, 'package.json'));
fs.copyFileSync(path.join(__dirname, 'server.mjs'), path.join(APP_DIR, 'server.mjs'));
fs.copyFileSync(path.join(__dirname, 'cli.mjs'), path.join(APP_DIR, 'cli.mjs'));
copyDirFiltered(path.join(__dirname, 'src'), path.join(APP_DIR, 'src'));
copyDirFiltered(path.join(__dirname, 'public'), path.join(APP_DIR, 'public'));

// Copy only the 2 needed pdfjs-dist runtime files into app/public/vendor/
const vendorDir = path.join(APP_DIR, 'public', 'vendor');
fs.mkdirSync(vendorDir, { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.mjs'),
  path.join(vendorDir, 'pdf.mjs')
);
fs.copyFileSync(
  path.join(__dirname, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.mjs'),
  path.join(vendorDir, 'pdf.worker.mjs')
);

console.log('4. Menyalin dependencies (tanpa folder pdfjs-dist yang besar)...');
copyDirFiltered(
  path.join(__dirname, 'node_modules'),
  path.join(APP_DIR, 'node_modules'),
  new Set(['pdfjs-dist', '.bin', '.package-lock.json'])
);

console.log('5. Membuat launcher portable 1-klik...');
const webBat = `@echo off
title BOT RAPIKAN PDF PRO (Portable)
cd /d "%~dp0"
set "BOT_OUTPUT_DIR=%~dp0HASIL_RAPI"
echo ========================================================
echo   BOT RAPIKAN PDF PRO - MODE PORTABLE (100%% OFFLINE)
echo   Browser akan terbuka otomatis dalam beberapa detik...
echo   Jangan tutup jendela ini selama memakai aplikasi.
echo ========================================================
"%~dp0runtime\\node.exe" "%~dp0app\\server.mjs" --open
pause
`;
fs.writeFileSync(path.join(PORTABLE_DIR, 'BOT_RAPIKAN_PDF.bat'), webBat, 'utf8');

const folderBat = `@echo off
title BOT RAPIKAN PDF PRO - Auto Folder Batch (Portable)
cd /d "%~dp0"
set "BOT_INPUT_DIR=%~dp0INPUT_PDF"
set "BOT_OUTPUT_DIR=%~dp0HASIL_RAPI"
echo ========================================================
echo   MERAPIKAN SEMUA FILE PDF DI FOLDER INPUT_PDF...
echo ========================================================
"%~dp0runtime\\node.exe" "%~dp0app\\cli.mjs"
echo.
echo Membuka folder HASIL_RAPI...
explorer.exe "%~dp0HASIL_RAPI"
pause
`;
fs.writeFileSync(path.join(PORTABLE_DIR, 'RAPIKAN_FOLDER_OTOMATIS.bat'), folderBat, 'utf8');

const readmeTxt = `================================================================
  BOT RAPIKAN PDF PRO — VERSI PORTABLE (100% OFFLINE)
  Tidak perlu install Node.js atau aplikasi tambahan!
================================================================

CARA PAKAI DI KOMPUTER / LAPTOP WINDOWS MANA SAJA:
1. Copy seluruh folder "PORTABLE_BOT_RAPIKAN_PDF" ini (bisa lewat Flashdisk).
2. Klik 2x file: BOT_RAPIKAN_PDF.bat
3. Browser (Chrome/Edge) akan terbuka otomatis.
4. LANGKAH 1 (WAJIB): Masukkan 1 file PDF contoh/pedoman yang sudah rapi.
5. LANGKAH 2: Masukkan banyak file PDF siswa sekaligus / 1 folder kelas /
   1 file PDF gabungan 1 kelas.
6. Klik "Rapikan Semua Sekarang" -> Download ZIP / Gabung Siap Print /
   atau klik "Simpan Langsung ke Folder HASIL_RAPI".

ALTERNATIF TANPA BROWSER:
- Taruh semua PDF ke folder "INPUT_PDF", lalu klik 2x "RAPIKAN_FOLDER_OTOMATIS.bat".
  Hasil otomatis keluar di folder "HASIL_RAPI".
`;
fs.writeFileSync(path.join(PORTABLE_DIR, 'CARA_PAKAI.txt'), readmeTxt, 'utf8');

console.log('Selesai membuat folder portable:', PORTABLE_DIR);
