# Bot Rapikan PDF Pro (e-Rapor Batch, 1 Kelas & Print Massal)

Alat otomasi lokal (100% offline) untuk merapikan jumlah halaman PDF e-Rapor yang meluber (misal 3 halaman → pas 2 halaman) **tanpa mengubah 1 huruf pun dari isi teks**, mempertahankan **100% font & vektor asli (A4)**, serta dilengkapi fitur **Print Massal 1-Klik**.

## Fitur Utama
- **Pedoman Wajib (Langkah 1):** Upload 1 file contoh PDF yang sudah rapi sebagai acuan target jumlah halaman, ukuran kertas (A4), dan batas margin.
- **Mode Batch Banyak File & 1 File 1 Kelas:** Mendukung upload puluhan file PDF siswa sekaligus, pilih 1 folder penuh, maupun 1 file PDF gabungan 1 kelas (otomatis mendeteksi batas tiap siswa berdasarkan Nama/NIS & nomor halaman).
- **100% Vektor & Font Ori Persis:** Memproses stream vektor PDF langsung (bukan gambar/screenshot), sehingga hasil cetak tajam persis seperti cetak langsung dari e-Rapor.
- **Print Massal 1-Klik:** Gabungkan & cetak puluhan file rapor sekaligus secara urut (`01` → `32`), termasuk mode **Hanya Halaman Ganjil (Depan)**, **Hanya Halaman Genap (Belakang)**, dan **Balik Urutan (Reverse)** untuk cetak bolak-balik manual.
- **Preview Visual Sebelum vs Sesudah:** Cek perbandingan halaman langsung di browser secara offline.
- **Mode Portable:** Jalankan `node build_portable.mjs` untuk memaketkan versi portable mandiri (sudah termasuk `node.exe`).

## Cara Menjalankan
```bash
npm install
npm start
```
Lalu buka **http://localhost:3847** di browser (atau klik 2x `JALANKAN_WEB_APP.bat` di Windows).

## Mode Auto-Folder (CLI)
Taruh file PDF di folder `INPUT_PDF`, lalu jalankan:
```bash
npm run cli
```
Hasil otomatis tersimpan di folder `HASIL_RAPI`.
