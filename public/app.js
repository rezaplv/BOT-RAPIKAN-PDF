import * as pdfjsLib from '/vendor/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';

let activeMetrics = null;
let queuedFiles = [];
let currentBatchId = null;

// DOM Elements — Step 1 (Required Reference)
const step1Card = document.getElementById('step1Card');
const refStatusBadge = document.getElementById('refStatusBadge');
const refDropZone = document.getElementById('refDropZone');
const refActivePanel = document.getElementById('refActivePanel');
const inputRefFile = document.getElementById('inputRefFile');
const btnPickRef = document.getElementById('btnPickRef');
const btnChangeRef = document.getElementById('btnChangeRef');
const btnRemoveRef = document.getElementById('btnRemoveRef');
const pedomanFileName = document.getElementById('pedomanFileName');
const pedomanTargetPages = document.getElementById('pedomanTargetPages');
const pedomanPaperSize = document.getElementById('pedomanPaperSize');
const pedomanStudentName = document.getElementById('pedomanStudentName');
const inputTargetPages = document.getElementById('inputTargetPages');
const btnOpenOutputFolder = document.getElementById('btnOpenOutputFolder');

// DOM Elements — Step 2 (Batch Upload)
const step2Card = document.getElementById('step2Card');
const step2StatusBadge = document.getElementById('step2StatusBadge');
const step2LockNotice = document.getElementById('step2LockNotice');
const dropZone = document.getElementById('dropZone');
const inputPdfFiles = document.getElementById('inputPdfFiles');
const inputPdfFolder = document.getElementById('inputPdfFolder');
const btnPickFiles = document.getElementById('btnPickFiles');
const btnPickFolder = document.getElementById('btnPickFolder');

const queuePanel = document.getElementById('queuePanel');
const queueCountText = document.getElementById('queueCountText');
const queueList = document.getElementById('queueList');
const btnClearQueue = document.getElementById('btnClearQueue');
const btnProcessNow = document.getElementById('btnProcessNow');

const loadingPanel = document.getElementById('loadingPanel');
const loadingTitle = document.getElementById('loadingTitle');

const resultSection = document.getElementById('resultSection');
const resultSubtext = document.getElementById('resultSubtext');
const saveNotice = document.getElementById('saveNotice');
const btnSaveToFolder = document.getElementById('btnSaveToFolder');
const btnDownloadZipFiles = document.getElementById('btnDownloadZipFiles');
const btnDownloadZipStudents = document.getElementById('btnDownloadZipStudents');
const btnDownloadMergedClass = document.getElementById('btnDownloadMergedClass');

const statStudents = document.getElementById('statStudents');
const statCompacted = document.getElementById('statCompacted');
const statUnchanged = document.getElementById('statUnchanged');
const statPages = document.getElementById('statPages');
const resultTableBody = document.getElementById('resultTableBody');

const previewSection = document.getElementById('previewSection');
const previewTitle = document.getElementById('previewTitle');
const previewBeforeLabel = document.getElementById('previewBeforeLabel');
const previewAfterLabel = document.getElementById('previewAfterLabel');
const previewBeforePages = document.getElementById('previewBeforePages');
const previewAfterPages = document.getElementById('previewAfterPages');
const btnClosePreview = document.getElementById('btnClosePreview');

function syncStepStateUI() {
  const hasRef = Boolean(activeMetrics && activeMetrics.referenceFile);

  if (hasRef) {
    // Step 1: Done
    step1Card.classList.remove('step-active');
    step1Card.classList.add('step-done');
    refStatusBadge.className = 'badge badge-compacted';
    refStatusBadge.textContent = '✅ Pedoman Sudah Masuk';
    refDropZone.classList.add('hidden');
    refActivePanel.classList.remove('hidden');

    pedomanFileName.textContent = activeMetrics.referenceFile;
    pedomanTargetPages.textContent = String(activeMetrics.targetPages || 2);
    pedomanPaperSize.textContent = activeMetrics.paperLabel || 'A4 (210 × 297 mm)';
    pedomanStudentName.textContent = activeMetrics.referenceName || '-';
    inputTargetPages.value = String(activeMetrics.targetPages || 2);

    // Step 2: Unlocked & Active!
    step2Card.classList.remove('step-locked');
    step2Card.classList.add('step-active');
    step2StatusBadge.className = 'badge badge-indigo';
    step2StatusBadge.textContent = '⚡ Siap Upload File PDF';
    step2LockNotice.classList.add('hidden');
    dropZone.classList.remove('dropzone-disabled');
    btnPickFiles.disabled = false;
    btnPickFolder.disabled = false;
  } else {
    // Step 1: Required
    step1Card.classList.add('step-active');
    step1Card.classList.remove('step-done');
    refStatusBadge.className = 'badge badge-warn';
    refStatusBadge.textContent = '⚠️ Belum Ada Pedoman';
    refDropZone.classList.remove('hidden');
    refActivePanel.classList.add('hidden');

    // Step 2: Locked
    step2Card.classList.add('step-locked');
    step2Card.classList.remove('step-active');
    step2StatusBadge.className = 'badge badge-locked';
    step2StatusBadge.textContent = '🔒 Masukkan Pedoman di Langkah 1 Dulu';
    step2LockNotice.classList.remove('hidden');
    dropZone.classList.add('dropzone-disabled');
    btnPickFiles.disabled = true;
    btnPickFolder.disabled = true;
  }
}

inputTargetPages.addEventListener('change', () => {
  const v = Math.max(1, parseInt(inputTargetPages.value || '2', 10));
  inputTargetPages.value = String(v);
  pedomanTargetPages.textContent = String(v);
  if (activeMetrics) activeMetrics.targetPages = v;
});

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Handle Step 1 Reference PDF upload (click or drag-drop)
async function loadReferenceFile(file) {
  if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
    alert('File contoh pedoman harus berformat .PDF ya bro!');
    return;
  }
  const prevBtnText = btnPickRef.textContent;
  btnPickRef.textContent = '⏳ Membaca File Contoh Pedoman...';
  btnPickRef.disabled = true;
  btnChangeRef.disabled = true;
  try {
    const base64 = await fileToBase64(file);
    const res = await fetch('/api/reference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, base64 }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Gagal membaca pedoman');
    activeMetrics = data.metrics;
    syncStepStateUI();
  } catch (err) {
    alert('Gagal membaca file contoh pedoman: ' + err.message);
  } finally {
    btnPickRef.textContent = prevBtnText;
    btnPickRef.disabled = false;
    btnChangeRef.disabled = false;
    inputRefFile.value = '';
  }
}

btnPickRef.addEventListener('click', e => {
  e.stopPropagation();
  inputRefFile.click();
});
refDropZone.addEventListener('click', () => inputRefFile.click());
btnChangeRef.addEventListener('click', () => inputRefFile.click());
btnRemoveRef.addEventListener('click', () => {
  activeMetrics = null;
  queuedFiles = [];
  renderQueue();
  resultSection.classList.add('hidden');
  previewSection.classList.add('hidden');
  syncStepStateUI();
});

inputRefFile.addEventListener('change', () => {
  const file = inputRefFile.files?.[0];
  if (file) loadReferenceFile(file);
});

refDropZone.addEventListener('dragover', e => {
  e.preventDefault();
  refDropZone.classList.add('dragover');
});
refDropZone.addEventListener('dragleave', () => {
  refDropZone.classList.remove('dragover');
});
refDropZone.addEventListener('drop', e => {
  e.preventDefault();
  refDropZone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) loadReferenceFile(file);
});

// Open HASIL_RAPI folder
btnOpenOutputFolder.addEventListener('click', async () => {
  await fetch('/api/open-folder', { method: 'POST' });
});

// Step 2: File picking & drag-drop
btnPickFiles.addEventListener('click', e => {
  e.stopPropagation();
  if (!activeMetrics) return;
  inputPdfFiles.click();
});

btnPickFolder.addEventListener('click', e => {
  e.stopPropagation();
  if (!activeMetrics) return;
  inputPdfFolder.click();
});

dropZone.addEventListener('click', () => {
  if (!activeMetrics) return;
  inputPdfFiles.click();
});

dropZone.addEventListener('dragover', e => {
  if (!activeMetrics) return;
  e.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('dragover');
});

dropZone.addEventListener('drop', async e => {
  if (!activeMetrics) return;
  e.preventDefault();
  dropZone.classList.remove('dragover');
  const items = e.dataTransfer?.items;
  if (items && items.length > 0) {
    const collected = [];
    const entries = [];
    for (let i = 0; i < items.length; i++) {
      const entry = items[i].webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    }
    if (entries.length > 0) {
      for (const entry of entries) {
        await traverseFileTree(entry, collected);
      }
      addFilesToQueue(collected);
      return;
    }
  }
  if (e.dataTransfer?.files) {
    addFilesToQueue(Array.from(e.dataTransfer.files));
  }
});

async function traverseFileTree(entry, out) {
  if (entry.isFile) {
    const file = await new Promise(res => entry.file(res));
    if (file && file.name.toLowerCase().endsWith('.pdf')) {
      out.push(file);
    }
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    let batch;
    do {
      batch = await new Promise(res => reader.readEntries(res));
      for (const child of batch) {
        await traverseFileTree(child, out);
      }
    } while (batch.length > 0);
  }
}

inputPdfFiles.addEventListener('change', () => {
  if (inputPdfFiles.files) addFilesToQueue(Array.from(inputPdfFiles.files));
  inputPdfFiles.value = '';
});

inputPdfFolder.addEventListener('change', () => {
  if (inputPdfFolder.files) addFilesToQueue(Array.from(inputPdfFolder.files));
  inputPdfFolder.value = '';
});

function addFilesToQueue(files) {
  const pdfs = files.filter(f => f.name.toLowerCase().endsWith('.pdf'));
  if (pdfs.length === 0) {
    alert('Pilih file berformat .PDF ya bro!');
    return;
  }

  for (const f of pdfs) {
    const exists = queuedFiles.some(q => q.name === f.name && q.size === f.size);
    if (!exists) queuedFiles.push(f);
  }

  queuedFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  renderQueue();
}

function renderQueue() {
  if (queuedFiles.length === 0) {
    queuePanel.classList.add('hidden');
    return;
  }
  queuePanel.classList.remove('hidden');
  queueCountText.textContent = `${queuedFiles.length} file PDF dipilih`;
  queueList.innerHTML = '';

  queuedFiles.forEach((f, idx) => {
    const chip = document.createElement('div');
    chip.className = 'chip';
    const span = document.createElement('span');
    span.textContent = f.name;
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.title = 'Hapus dari antrean';
    btn.addEventListener('click', () => {
      queuedFiles.splice(idx, 1);
      renderQueue();
    });
    chip.append(span, btn);
    queueList.appendChild(chip);
  });
}

btnClearQueue.addEventListener('click', () => {
  queuedFiles = [];
  renderQueue();
});

// Process Batch Now
btnProcessNow.addEventListener('click', async () => {
  if (!activeMetrics) {
    alert('Masukkan File Contoh / Pedoman di Langkah 1 terlebih dahulu ya bro!');
    return;
  }
  if (queuedFiles.length === 0) return;

  loadingPanel.classList.remove('hidden');
  resultSection.classList.add('hidden');
  previewSection.classList.add('hidden');
  saveNotice.classList.add('hidden');
  loadingTitle.textContent = `Sedang merapikan ${queuedFiles.length} file PDF secara batch...`;

  try {
    const encodedFiles = [];
    for (const f of queuedFiles) {
      const base64 = await fileToBase64(f);
      encodedFiles.push({ fileName: f.name, base64 });
    }

    const targetPages = Math.max(1, parseInt(inputTargetPages.value || '2', 10));
    const res = await fetch('/api/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: encodedFiles,
        metrics: activeMetrics,
        targetPages,
      }),
    });

    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Gagal memproses PDF.');

    currentBatchId = data.batchId;
    renderBatchResults(data);
  } catch (err) {
    alert('Terjadi kesalahan: ' + err.message);
  } finally {
    loadingPanel.classList.add('hidden');
  }
});

function renderBatchResults(data) {
  const { batchId, elapsedMs, summary, files } = data;
  resultSection.classList.remove('hidden');

  resultSubtext.textContent = `Diproses dalam ${(elapsedMs / 1000).toFixed(2)} detik • Mengikuti Pedoman: ${activeMetrics?.referenceFile || '-'} (${summary.targetPages} halaman/siswa) • 100% isi & font ori persis.`;

  statStudents.textContent = String(summary.totalStudents);
  statCompacted.textContent = String(summary.totalCompacted);
  statUnchanged.textContent = String(summary.totalUnchanged);
  statPages.textContent = `${summary.totalOrigPages} → ${summary.totalFinalPages}`;

  btnDownloadZipFiles.href = `/api/batch/${batchId}/download-zip?mode=files`;
  btnDownloadMergedClass.href = `/api/batch/${batchId}/download-merged`;

  if (summary.hasMultiStudentFile) {
    btnDownloadZipStudents.classList.remove('hidden');
    btnDownloadZipStudents.href = `/api/batch/${batchId}/download-zip?mode=students`;
  } else {
    btnDownloadZipStudents.classList.add('hidden');
  }

  resultTableBody.innerHTML = '';
  let rowNum = 0;

  for (const pf of files) {
    pf.students.forEach((st, stIdx) => {
      rowNum++;
      const tr = document.createElement('tr');

      const isCompacted = st.status === 'compacted';
      const badgeClass = isCompacted ? 'badge badge-compacted' : 'badge badge-unchanged';
      const badgeText = isCompacted
        ? `✨ Dirapikan (${st.originalPages} → ${st.finalPages} Hal)`
        : `✓ Sudah Rapi (${st.finalPages} Hal)`;

      const scaleLabel =
        st.scalePercent === 100
          ? '100% Ori (Skala 1:1)'
          : `100% Teks Ori (Fit ${st.scalePercent}%)`;

      const dlUrl =
        pf.studentCount > 1
          ? `/api/batch/${batchId}/file/${pf.fileIndex}/student/${stIdx}?download=1`
          : `/api/batch/${batchId}/file/${pf.fileIndex}/fixed?download=1`;

      tr.innerHTML = `
        <td>${rowNum}</td>
        <td><strong>${escapeHtml(pf.fileName)}</strong>${pf.studentCount > 1 ? ` <span class="muted">(1 Kelas: ${pf.studentCount} siswa)</span>` : ''}</td>
        <td><strong>${escapeHtml(st.studentName || '-')}</strong></td>
        <td>${escapeHtml([st.nis, st.kelas].filter(Boolean).join(' • ') || '-')}</td>
        <td><strong>${st.originalPages}</strong> → <strong>${st.finalPages}</strong> hal</td>
        <td>${scaleLabel}</td>
        <td><span class="${badgeClass}">${badgeText}</span></td>
        <td>
          <div class="row-actions">
            <button class="btn btn-sm btn-outline btn-preview" data-file-idx="${pf.fileIndex}" data-file-name="${escapeHtml(pf.fileName)}" data-orig-pages="${pf.originalPages}" data-final-pages="${pf.finalPages}">
              👁️ Preview
            </button>
            <a class="btn btn-sm btn-primary" href="${dlUrl}">
              ⬇️ PDF
            </a>
          </div>
        </td>
      `;

      resultTableBody.appendChild(tr);
    });
  }

  resultTableBody.querySelectorAll('.btn-preview').forEach(btn => {
    btn.addEventListener('click', () => {
      const fileIdx = Number(btn.dataset.fileIdx);
      const fileName = btn.dataset.fileName;
      const origPages = Number(btn.dataset.origPages);
      const finalPages = Number(btn.dataset.finalPages);
      openVisualPreview(batchId, fileIdx, fileName, origPages, finalPages);
    });
  });

  const firstCompactedFile = files.find(f => f.compactedCount > 0) || files[0];
  if (firstCompactedFile && firstCompactedFile.finalPages <= 10) {
    openVisualPreview(
      batchId,
      firstCompactedFile.fileIndex,
      firstCompactedFile.fileName,
      firstCompactedFile.originalPages,
      firstCompactedFile.finalPages
    );
  }
}

// Save all directly to local workspace folder HASIL_RAPI
btnSaveToFolder.addEventListener('click', async () => {
  if (!currentBatchId) return;
  try {
    btnSaveToFolder.disabled = true;
    btnSaveToFolder.textContent = '⏳ Menyimpan...';
    const res = await fetch(`/api/batch/${currentBatchId}/save-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'Gagal menyimpan');
    saveNotice.classList.remove('hidden');
    saveNotice.innerHTML = `✅ Berhasil menyimpan <strong>${data.savedCount} file PDF rapi</strong> langsung ke folder: <code>${escapeHtml(data.outputDir)}</code>`;
  } catch (err) {
    alert('Gagal menyimpan ke folder: ' + err.message);
  } finally {
    btnSaveToFolder.disabled = false;
    btnSaveToFolder.textContent = '💾 Simpan Langsung ke Folder HASIL_RAPI';
  }
});

// Render visual side-by-side PDF canvas preview using pdfjs-dist
async function openVisualPreview(batchId, fileIdx, fileName, origPages, finalPages) {
  previewSection.classList.remove('hidden');
  previewTitle.textContent = `Preview Perbandingan: ${fileName}`;
  previewBeforeLabel.textContent = `SEBELUM (${origPages} Halaman)`;
  previewAfterLabel.textContent = `SESUDAH (${finalPages} Halaman — 100% Ori Persis)`;

  previewBeforePages.innerHTML = '<p class="muted">Memuat halaman asli...</p>';
  previewAfterPages.innerHTML = '<p class="muted">Memuat halaman hasil rapi...</p>';

  previewSection.scrollIntoView({ behavior: 'smooth', block: 'start' });

  const origUrl = `/api/batch/${batchId}/file/${fileIdx}/original`;
  const fixedUrl = `/api/batch/${batchId}/file/${fileIdx}/fixed`;

  await Promise.all([
    renderPdfToContainer(origUrl, previewBeforePages, 12),
    renderPdfToContainer(fixedUrl, previewAfterPages, 12),
  ]);
}

async function renderPdfToContainer(url, container, maxPages = 12) {
  try {
    const loadingTask = pdfjsLib.getDocument(url);
    const pdf = await loadingTask.promise;
    container.innerHTML = '';

    const count = Math.min(pdf.numPages, maxPages);
    for (let pageNum = 1; pageNum <= count; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.35 });

      const wrap = document.createElement('div');
      wrap.className = 'page-canvas-wrap';

      const label = document.createElement('div');
      label.className = 'page-canvas-label';
      label.textContent = `Halaman ${pageNum} dari ${pdf.numPages}`;

      const canvas = document.createElement('canvas');
      canvas.width = viewport.width;
      canvas.height = viewport.height;

      wrap.append(label, canvas);
      container.appendChild(wrap);

      const ctx = canvas.getContext('2d');
      await page.render({ canvasContext: ctx, viewport }).promise;
    }

    if (pdf.numPages > maxPages) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = `Menampilkan ${maxPages} halaman pertama dari total ${pdf.numPages} halaman. Download PDF untuk melihat seluruhnya.`;
      container.appendChild(note);
    }
  } catch (err) {
    container.innerHTML = `<p class="muted">Gagal memuat preview: ${escapeHtml(err.message)}</p>`;
  }
}

btnClosePreview.addEventListener('click', () => {
  previewSection.classList.add('hidden');
});

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Start with Step 1 required (Step 2 locked until pedoman is uploaded)
syncStepStateUI();

// =========================================================================
// MODE TABS & PRINT MASSAL LANGSUNG (1 KLIK)
// =========================================================================
const tabFixMode = document.getElementById('tabFixMode');
const tabPrintMode = document.getElementById('tabPrintMode');
const fixModeView = document.getElementById('fixModeView');
const printModeView = document.getElementById('printModeView');
const btnPrintBatchResult = document.getElementById('btnPrintBatchResult');

const printDropZone = document.getElementById('printDropZone');
const inputPrintFiles = document.getElementById('inputPrintFiles');
const inputPrintFolder = document.getElementById('inputPrintFolder');
const btnPickPrintFiles = document.getElementById('btnPickPrintFiles');
const btnPickPrintFolder = document.getElementById('btnPickPrintFolder');
const printQueuePanel = document.getElementById('printQueuePanel');
const printQueueCountText = document.getElementById('printQueueCountText');
const printQueueMeta = document.getElementById('printQueueMeta');
const printQueueList = document.getElementById('printQueueList');
const btnClearPrintQueue = document.getElementById('btnClearPrintQueue');
const selectPrintFilter = document.getElementById('selectPrintFilter');
const chkPrintReverse = document.getElementById('chkPrintReverse');
const btnPrintAllNow = document.getElementById('btnPrintAllNow');
const btnOpenPrintTab = document.getElementById('btnOpenPrintTab');
const btnDownloadPrintPdf = document.getElementById('btnDownloadPrintPdf');
const printStatusNotice = document.getElementById('printStatusNotice');
const hiddenPrintFrame = document.getElementById('hiddenPrintFrame');

let printQueuedFiles = [];
let currentPrintJobId = null;
let currentPrintJobSignature = '';
let activePrintBlobUrl = null;

tabFixMode.addEventListener('click', () => {
  tabFixMode.classList.add('active');
  tabPrintMode.classList.remove('active');
  fixModeView.classList.remove('hidden');
  printModeView.classList.add('hidden');
});

tabPrintMode.addEventListener('click', () => {
  tabPrintMode.classList.add('active');
  tabFixMode.classList.remove('active');
  printModeView.classList.remove('hidden');
  fixModeView.classList.add('hidden');
});

/**
 * Trigger native browser Print Dialog for a merged vector PDF URL (100% crisp A4 vector).
 */
async function triggerDirectPdfPrint(pdfUrl, statusEl = null) {
  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML = '⏳ Menyiapkan dokumen PDF gabungan untuk jendela Print...';
  }
  const res = await fetch(pdfUrl);
  if (!res.ok) throw new Error('Gagal mengambil dokumen PDF gabungan untuk dicetak.');
  const blob = await res.blob();

  if (activePrintBlobUrl) {
    URL.revokeObjectURL(activePrintBlobUrl);
  }
  activePrintBlobUrl = URL.createObjectURL(blob);

  await new Promise((resolve, reject) => {
    hiddenPrintFrame.onload = () => {
      try {
        setTimeout(() => {
          hiddenPrintFrame.contentWindow.focus();
          hiddenPrintFrame.contentWindow.print();
          resolve();
        }, 250);
      } catch (err) {
        reject(err);
      }
    };
    hiddenPrintFrame.src = activePrintBlobUrl;
  });

  if (statusEl) {
    statusEl.classList.remove('hidden');
    statusEl.innerHTML =
      '✅ Jendela Print terbuka! Pastikan pilih kertas <strong>A4</strong> dan skala <strong>Actual Size / 100%</strong> lalu klik <strong>Print</strong>.';
  }
}

// 1-Click Print Massal directly from Rapikan Batch Results
btnPrintBatchResult.addEventListener('click', async () => {
  if (!currentBatchId) return;
  const origText = btnPrintBatchResult.textContent;
  try {
    btnPrintBatchResult.disabled = true;
    btnPrintBatchResult.textContent = '⏳ Menyiapkan Print...';
    await triggerDirectPdfPrint(
      `/api/batch/${currentBatchId}/download-merged?inline=1`,
      saveNotice
    );
  } catch (err) {
    alert('Gagal membuka dialog Print otomatis: ' + err.message);
  } finally {
    btnPrintBatchResult.disabled = false;
    btnPrintBatchResult.textContent = origText;
  }
});

// Dedicated Print Massal Tab: file picking & drag-drop
btnPickPrintFiles.addEventListener('click', e => {
  e.stopPropagation();
  inputPrintFiles.click();
});
btnPickPrintFolder.addEventListener('click', e => {
  e.stopPropagation();
  inputPrintFolder.click();
});
printDropZone.addEventListener('click', () => inputPrintFiles.click());

printDropZone.addEventListener('dragover', e => {
  e.preventDefault();
  printDropZone.classList.add('dragover');
});
printDropZone.addEventListener('dragleave', () => {
  printDropZone.classList.remove('dragover');
});
printDropZone.addEventListener('drop', async e => {
  e.preventDefault();
  printDropZone.classList.remove('dragover');
  const items = e.dataTransfer?.items;
  if (items && items.length > 0) {
    const collected = [];
    const entries = [];
    for (let i = 0; i < items.length; i++) {
      const entry = items[i].webkitGetAsEntry?.();
      if (entry) entries.push(entry);
    }
    if (entries.length > 0) {
      for (const entry of entries) {
        await traverseFileTree(entry, collected);
      }
      addPrintFilesToQueue(collected);
      return;
    }
  }
  if (e.dataTransfer?.files) {
    addPrintFilesToQueue(Array.from(e.dataTransfer.files));
  }
});

inputPrintFiles.addEventListener('change', () => {
  if (inputPrintFiles.files) addPrintFilesToQueue(Array.from(inputPrintFiles.files));
  inputPrintFiles.value = '';
});
inputPrintFolder.addEventListener('change', () => {
  if (inputPrintFolder.files) addPrintFilesToQueue(Array.from(inputPrintFolder.files));
  inputPrintFolder.value = '';
});

function addPrintFilesToQueue(files) {
  const pdfs = files.filter(f => f.name.toLowerCase().endsWith('.pdf'));
  if (pdfs.length === 0) {
    alert('Pilih file berformat .PDF ya bro!');
    return;
  }
  for (const f of pdfs) {
    const exists = printQueuedFiles.some(q => q.name === f.name && q.size === f.size);
    if (!exists) printQueuedFiles.push(f);
  }
  printQueuedFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  currentPrintJobId = null;
  currentPrintJobSignature = '';
  renderPrintQueue();
}

function renderPrintQueue() {
  if (printQueuedFiles.length === 0) {
    printQueuePanel.classList.add('hidden');
    printStatusNotice.classList.add('hidden');
    return;
  }
  printQueuePanel.classList.remove('hidden');
  printQueueCountText.textContent = `${printQueuedFiles.length} file PDF siap dicetak massal`;
  printQueueMeta.textContent = ' — otomatis urut sesuai nomor file';
  printQueueList.innerHTML = '';

  printQueuedFiles.forEach((f, idx) => {
    const chip = document.createElement('div');
    chip.className = 'chip';
    const span = document.createElement('span');
    span.textContent = `${idx + 1}. ${f.name}`;
    const btn = document.createElement('button');
    btn.textContent = '✕';
    btn.title = 'Hapus dari antrean cetak';
    btn.addEventListener('click', () => {
      printQueuedFiles.splice(idx, 1);
      currentPrintJobId = null;
      currentPrintJobSignature = '';
      renderPrintQueue();
    });
    chip.append(span, btn);
    printQueueList.appendChild(chip);
  });
}

btnClearPrintQueue.addEventListener('click', () => {
  printQueuedFiles = [];
  currentPrintJobId = null;
  currentPrintJobSignature = '';
  renderPrintQueue();
});

async function ensurePrintJobUploaded() {
  const sig = printQueuedFiles.map(f => `${f.name}:${f.size}`).join('|');
  if (currentPrintJobId && currentPrintJobSignature === sig) {
    return currentPrintJobId;
  }
  const encodedFiles = [];
  for (const f of printQueuedFiles) {
    const base64 = await fileToBase64(f);
    encodedFiles.push({ fileName: f.name, base64 });
  }
  const res = await fetch('/api/print-batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: encodedFiles }),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Gagal menggabungkan file PDF untuk cetak.');

  currentPrintJobId = data.printId;
  currentPrintJobSignature = sig;
  printQueueMeta.textContent = ` — total ${data.totalPages} halaman siap cetak`;
  return currentPrintJobId;
}

function buildPrintQuery(download = false) {
  const filter = selectPrintFilter.value || 'all';
  const reverse = chkPrintReverse.checked ? '1' : '0';
  return `?filter=${encodeURIComponent(filter)}&reverse=${reverse}${download ? '&download=1' : ''}`;
}

btnPrintAllNow.addEventListener('click', async () => {
  if (printQueuedFiles.length === 0) return;
  const origText = btnPrintAllNow.textContent;
  try {
    btnPrintAllNow.disabled = true;
    btnPrintAllNow.textContent = '⏳ Menggabungkan & Membuka Print...';
    const printId = await ensurePrintJobUploaded();
    const url = `/api/print-batch/${printId}/pdf${buildPrintQuery(false)}`;
    await triggerDirectPdfPrint(url, printStatusNotice);
  } catch (err) {
    alert('Gagal mencetak massal: ' + err.message);
  } finally {
    btnPrintAllNow.disabled = false;
    btnPrintAllNow.textContent = origText;
  }
});

btnOpenPrintTab.addEventListener('click', async () => {
  if (printQueuedFiles.length === 0) return;
  try {
    btnOpenPrintTab.disabled = true;
    const printId = await ensurePrintJobUploaded();
    const url = `/api/print-batch/${printId}/pdf${buildPrintQuery(false)}`;
    window.open(url, '_blank');
  } catch (err) {
    alert('Gagal membuka PDF gabungan: ' + err.message);
  } finally {
    btnOpenPrintTab.disabled = false;
  }
});

btnDownloadPrintPdf.addEventListener('click', async () => {
  if (printQueuedFiles.length === 0) return;
  try {
    btnDownloadPrintPdf.disabled = true;
    const printId = await ensurePrintJobUploaded();
    const url = `/api/print-batch/${printId}/pdf${buildPrintQuery(true)}`;
    window.location.href = url;
  } catch (err) {
    alert('Gagal download PDF gabungan: ' + err.message);
  } finally {
    btnDownloadPrintPdf.disabled = false;
  }
});
