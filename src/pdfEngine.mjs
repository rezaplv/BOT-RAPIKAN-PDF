import zlib from 'zlib';
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFRawStream,
} from 'pdf-lib';
import {
  tokenizeContentStream,
  parseAtomicStatements,
  transformStatementTokens,
  serializeTokens,
} from './pdfStreamParser.mjs';

/**
 * Default layout metrics calibrated from 01_Rapor_AISYA WILFA YASHARO.pdf (2-page e-Rapor SMP reference).
 */
export const DEFAULT_REFERENCE_METRICS = {
  targetPages: 2,
  comfortBottomOffset: 19.5, // 36.85 + 19.5 = 56.35 pt (matches Aisya's 56.5 pt)
  hardBottomOffset: 9.5,     // 36.85 + 9.5  = 46.35 pt cushion before any scaling
  topBodyOffset: 11.33,      // 722.83 - 11.33 = 711.50 pt
};

/**
 * Decode the raw content stream(s) of a pdf-lib PDFPage into a single latin1 string.
 */
function decodePageContentStream(pdfDoc, page) {
  const contentsEntry = page.node.get(PDFName.of('Contents'));
  if (!contentsEntry) return '';

  const resolved = pdfDoc.context.lookup(contentsEntry);
  const streams = [];

  if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const item = pdfDoc.context.lookup(resolved.get(i));
      if (item instanceof PDFRawStream) {
        streams.push(item);
      }
    }
  } else if (resolved instanceof PDFRawStream) {
    streams.push(resolved);
  }

  const decodedParts = [];
  for (const stream of streams) {
    const rawBuf = Buffer.from(stream.contents);
    const filterObj = stream.dict.get(PDFName.of('Filter'));
    const filterName = filterObj ? filterObj.toString() : '';

    if (filterName.includes('FlateDecode')) {
      try {
        decodedParts.push(zlib.inflateSync(rawBuf).toString('latin1'));
      } catch {
        decodedParts.push(zlib.inflateRawSync(rawBuf).toString('latin1'));
      }
    } else {
      decodedParts.push(rawBuf.toString('latin1'));
    }
  }

  return decodedParts.join('\n');
}

/**
 * Replace a pdf-lib PDFPage's /Contents with a newly compressed FlateDecode stream.
 */
function setPageContentStream(pdfDoc, page, streamString) {
  const oldContentsRef = page.node.get(PDFName.of('Contents'));
  const compressed = zlib.deflateSync(Buffer.from(streamString, 'latin1'));
  const rawStream = PDFRawStream.of(
    pdfDoc.context.obj({
      Filter: PDFName.of('FlateDecode'),
      Length: compressed.length,
    }),
    Uint8Array.from(compressed)
  );
  const streamRef = pdfDoc.context.register(rawStream);
  page.node.set(PDFName.of('Contents'), streamRef);
  if (oldContentsRef) {
    pdfDoc.context.delete(oldContentsRef);
  }
}

/**
 * Analyze a single page: extract geometry, header/footer dividers, statements, and student identity.
 */
function analyzePage(pdfDoc, pageIndex) {
  const page = pdfDoc.getPage(pageIndex);
  const { width, height } = page.getSize();
  const contentStr = decodePageContentStream(pdfDoc, page);
  const tokens = tokenizeContentStream(contentStr);
  const statements = parseAtomicStatements(tokens);

  // Filter visible drawing statements
  const visibleDraws = statements.filter(
    s => s.kind === 'draw' && s.hasDrawing && s.minX < width + 10 && s.maxX > -10
  );

  // Detect header horizontal divider line (e.g. y = 722.83)
  let headerLineY = null;
  let footerLineY = null;

  for (const s of visibleDraws) {
    const spanW = s.maxX - s.minX;
    const spanH = s.maxY - s.minY;
    if (spanW > width * 0.5 && spanH < 4.0) {
      const midY = (s.minY + s.maxY) / 2;
      if (midY > height * 0.72) {
        if (headerLineY === null || midY < headerLineY) {
          headerLineY = midY;
        }
      } else if (midY < height * 0.15) {
        if (footerLineY === null || midY > footerLineY) {
          footerLineY = midY;
        }
      }
    }
  }

  if (headerLineY === null) headerLineY = height * 0.858; // ~722.83 on A4
  if (footerLineY === null) footerLineY = 36.85;

  // Group visible texts into horizontal lines to parse metadata cleanly
  const allTexts = [];
  for (const s of visibleDraws) {
    if (s.texts && s.texts.length > 0) {
      for (const t of s.texts) {
        if (t.x >= 0 && t.x <= width) {
          allTexts.push(t);
        }
      }
    }
  }

  allTexts.sort((a, b) => (Math.abs(b.y - a.y) > 2.5 ? b.y - a.y : a.x - b.x));
  const textLines = [];
  for (const t of allTexts) {
    const last = textLines[textLines.length - 1];
    if (last && Math.abs(last.y - t.y) <= 2.5) {
      last.items.push(t);
    } else {
      textLines.push({ y: t.y, items: [t] });
    }
  }

  for (const line of textLines) {
    line.items.sort((a, b) => a.x - b.x);
    line.text = line.items.map(it => it.text.trim()).filter(Boolean).join(' ');
  }

  let studentName = '';
  let nis = '';
  let kelas = '';
  let pageNumber = null;
  let hasReportTitle = false;

  for (const line of textLines) {
    const txt = line.text;

    if (/LAPORAN\s+HASIL\s+BELAJAR/i.test(txt)) {
      hasReportTitle = true;
    }

    // Header: Nama Murid : <NAMA> Kelas : <KELAS>
    if (!studentName && /(?:Nama\s+Murid|Nama\s+Peserta\s+Didik|Nama\s+Siswa)/i.test(txt)) {
      const m = txt.match(/(?:Nama\s+Murid|Nama\s+Peserta\s+Didik|Nama\s+Siswa)\s*:?\s*(.+?)(?:\s+(?:Kelas|Fase|Semester|Tahun)|$)/i);
      if (m && m[1]) {
        studentName = m[1].replace(/^:\s*/, '').trim();
      }
      const mk = txt.match(/Kelas\s*:?\s*(.+?)$/i);
      if (mk && mk[1]) {
        kelas = mk[1].replace(/^:\s*/, '').trim();
      }
    }

    // Header: NIS/NISN : 11643 / 3121173043
    if (!nis && /(?:NIS\s*\/\s*NISN|NISN|Nomor\s+Induk)/i.test(txt)) {
      const m = txt.match(/(?:NIS\s*\/\s*NISN|NISN|Nomor\s+Induk)\s*:?\s*([0-9A-Za-z/\s-]+?)(?:\s+(?:Fase|Kelas|Semester|Tahun)|$)/i);
      if (m && m[1]) {
        nis = m[1].replace(/^:\s*/, '').trim();
      }
    }

    // Footer: VIII E | ASSYAFA MUTIARA | 11643   Halaman : 3
    if (line.y <= footerLineY + 5) {
      const mp = txt.match(/(?:Halaman|Hal\.?|Page)\s*:?\s*(\d+)/i);
      if (mp) {
        pageNumber = parseInt(mp[1], 10);
      }
      if (txt.includes('|')) {
        const parts = txt
          .replace(/(?:Halaman|Hal\.?|Page)\s*:?\s*\d+.*$/i, '')
          .split('|')
          .map(p => p.trim());
        if (parts.length >= 3) {
          if (!kelas) kelas = parts[0];
          if (!studentName) studentName = parts[1];
          if (!nis) nis = parts[2];
        }
      }
    }
  }

  const nisShort = nis ? nis.split('/')[0].trim() : '';
  const studentKey = (nisShort || studentName)
    ? `${nisShort.toUpperCase()}::${studentName.toUpperCase()}`
    : '';

  return {
    pageIndex,
    width,
    height,
    headerLineY,
    footerLineY,
    statements,
    studentName,
    nis,
    nisShort,
    kelas,
    pageNumber,
    hasReportTitle,
    studentKey,
  };
}

/**
 * Group pages of a PDF into individual student chunks.
 * Supports both 1-file-1-student and 1-file-1-class (multi-student) PDFs.
 */
function segmentStudents(pageAnalyses) {
  const students = [];

  for (const p of pageAnalyses) {
    if (students.length === 0) {
      students.push({
        studentName: p.studentName || 'Siswa 1',
        nis: p.nisShort || p.nis || '',
        kelas: p.kelas || '',
        studentKey: p.studentKey,
        pages: [p],
      });
      continue;
    }

    const curr = students[students.length - 1];
    const diffKey = p.studentKey && curr.studentKey && p.studentKey !== curr.studentKey;
    const isExplicitFirstPage = p.pageNumber === 1 || p.hasReportTitle;

    if (diffKey || isExplicitFirstPage) {
      students.push({
        studentName: p.studentName || `Siswa ${students.length + 1}`,
        nis: p.nisShort || p.nis || '',
        kelas: p.kelas || '',
        studentKey: p.studentKey,
        pages: [p],
      });
    } else {
      curr.pages.push(p);
      if (!curr.studentName && p.studentName) curr.studentName = p.studentName;
      if (!curr.nis && (p.nisShort || p.nis)) curr.nis = p.nisShort || p.nis;
      if (!curr.kelas && p.kelas) curr.kelas = p.kelas;
    }
  }

  return students;
}

/**
 * Analyze an example/reference ("Pedoman") PDF to extract target page count and layout metrics.
 */
export async function analyzeReferencePdf(pdfBytes) {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalPages = doc.getPageCount();
  const analyses = [];
  for (let i = 0; i < totalPages; i++) {
    analyses.push(analyzePage(doc, i));
  }
  const students = segmentStudents(analyses);
  const refStudent = students[0];
  if (!refStudent) return { ...DEFAULT_REFERENCE_METRICS };

  const targetPages = refStudent.pages.length;
  const lastPage = refStudent.pages[refStudent.pages.length - 1];

  // Measure body top and bottom margins on the last page of the reference PDF
  const bodyDraws = lastPage.statements.filter(
    s =>
      s.kind === 'draw' &&
      s.hasDrawing &&
      s.minX < lastPage.width + 10 &&
      s.maxX > -10 &&
      s.minY < lastPage.headerLineY - 2.0 &&
      s.maxY > lastPage.footerLineY + 2.0
  );

  let topBodyOffset = DEFAULT_REFERENCE_METRICS.topBodyOffset;
  let comfortBottomOffset = DEFAULT_REFERENCE_METRICS.comfortBottomOffset;

  if (bodyDraws.length > 0) {
    const maxBodyY = Math.max(...bodyDraws.map(s => s.maxY));
    const minBodyY = Math.min(...bodyDraws.map(s => s.minY));
    topBodyOffset = Math.max(6.0, lastPage.headerLineY - maxBodyY);
    comfortBottomOffset = Math.max(10.0, Math.min(28.0, minBodyY - lastPage.footerLineY));
  }

  const ptToMm = pt => Math.round((pt * 25.4) / 72);
  const widthMm = ptToMm(lastPage.width);
  const heightMm = ptToMm(lastPage.height);
  const isA4 = Math.abs(widthMm - 210) <= 2 && Math.abs(heightMm - 297) <= 2;
  const isF4 = Math.abs(widthMm - 215) <= 4 && Math.abs(heightMm - 330) <= 5;
  const paperLabel = isA4
    ? `A4 (${widthMm} × ${heightMm} mm)`
    : isF4
      ? `F4 (${widthMm} × ${heightMm} mm)`
      : `${widthMm} × ${heightMm} mm`;

  return {
    targetPages,
    topBodyOffset,
    comfortBottomOffset,
    hardBottomOffset: Math.min(9.5, comfortBottomOffset * 0.5),
    referenceName: refStudent.studentName,
    widthPt: lastPage.width,
    heightPt: lastPage.height,
    paperLabel,
  };
}

/**
 * Merge any unique /Font or /XObject entries from `donorPage` into `targetPage` inside `outDoc`,
 * returning a `Map<oldName, newName>` for tokens in `donorPage` if renaming was required.
 */
function mergePageResources(outDoc, targetPage, donorPage, prefix) {
  const renameMap = new Map();
  const targetResRef = targetPage.node.get(PDFName.of('Resources'));
  const donorResRef = donorPage.node.get(PDFName.of('Resources'));
  if (!donorResRef) return renameMap;
  if (targetResRef && targetResRef.toString() === donorResRef.toString()) {
    // Identical /Resources object reference (standard FPDF case) -> zero remapping needed!
    return renameMap;
  }

  const targetRes = outDoc.context.lookup(targetResRef, PDFDict);
  const donorRes = outDoc.context.lookup(donorResRef, PDFDict);
  if (!targetRes || !donorRes) return renameMap;

  for (const subDictName of ['Font', 'XObject', 'ExtGState']) {
    const key = PDFName.of(subDictName);
    const donorSub = outDoc.context.lookup(donorRes.get(key));
    if (!(donorSub instanceof PDFDict)) continue;

    let targetSub = outDoc.context.lookup(targetRes.get(key));
    if (!(targetSub instanceof PDFDict)) {
      targetSub = outDoc.context.obj({});
      targetRes.set(key, targetSub);
    }

    for (const [entryName, entryVal] of donorSub.entries()) {
      const rawKey = entryName.toString(); // e.g. "/F1"
      const existing = targetSub.get(entryName);
      if (!existing) {
        targetSub.set(entryName, entryVal);
      } else if (existing.toString() !== entryVal.toString()) {
        const newKeyStr = `/${prefix}_${rawKey.slice(1)}`;
        targetSub.set(PDFName.of(newKeyStr.slice(1)), entryVal);
        renameMap.set(rawKey, newKeyStr);
      }
    }
  }

  return renameMap;
}

/**
 * Cluster body statements of a page into distinct horizontal visual sections (tables, boxes, signature rows).
 */
function extractPageBodySections(pageAnalysis, localMergeIdx) {
  const { width, headerLineY, footerLineY, statements } = pageAnalysis;
  const MERGE_EPS = 2.0; // Merges touching table borders (0pt) & line-spaced paragraphs (~0.9pt), keeps >=5pt gaps separate

  // Classify statements & find first footer draw index
  const classified = statements.map(stmt => {
    if (stmt.kind === 'state') {
      return { stmt, region: 'state' };
    }
    if (!stmt.hasDrawing || stmt.minX > width + 10 || stmt.maxX < -10) {
      return { stmt, region: 'offpage' };
    }
    if (stmt.minY >= headerLineY - 2.0) {
      return { stmt, region: 'header' };
    }
    if (stmt.maxY <= footerLineY + 2.0) {
      return { stmt, region: 'footer' };
    }
    return { stmt, region: 'body' };
  });

  // Collect vertical intervals for all body drawing statements
  const rawIntervals = [];
  for (const item of classified) {
    if (item.region !== 'body') continue;
    const h = item.stmt.maxY - item.stmt.minY;
    // Ignore full-page white background fills if any exist
    if (item.stmt.isPureFillRect && h > 450) continue;
    rawIntervals.push({ bottom: item.stmt.minY, top: item.stmt.maxY });
  }

  // Sort top-to-bottom and merge overlapping/touching Y intervals
  rawIntervals.sort((a, b) => b.top - a.top);
  const merged = [];
  for (const iv of rawIntervals) {
    let absorbed = false;
    for (const m of merged) {
      if (iv.top >= m.bottom - MERGE_EPS && iv.bottom <= m.top + MERGE_EPS) {
        m.top = Math.max(m.top, iv.top);
        m.bottom = Math.min(m.bottom, iv.bottom);
        absorbed = true;
        break;
      }
    }
    if (!absorbed) {
      merged.push({ ...iv });
    }
  }

  // Second pass merge in case an interval bridged two previous intervals
  merged.sort((a, b) => b.top - a.top);
  const sections = [];
  for (const iv of merged) {
    const prev = sections[sections.length - 1];
    if (prev && iv.top >= prev.bottom - MERGE_EPS) {
      prev.top = Math.max(prev.top, iv.top);
      prev.bottom = Math.min(prev.bottom, iv.bottom);
    } else {
      sections.push({
        localMergeIdx,
        top: iv.top,
        bottom: iv.bottom,
        height: iv.top - iv.bottom,
      });
    }
  }

  // Attach each body drawing statement to its enclosing section
  for (const item of classified) {
    if (item.region !== 'body') continue;
    const midY = (item.stmt.minY + item.stmt.maxY) / 2;
    let bestSec = sections[0] || null;
    let bestDist = Infinity;
    for (const sec of sections) {
      if (midY >= sec.bottom - 1 && midY <= sec.top + 1) {
        bestSec = sec;
        bestDist = 0;
        break;
      }
      const dist = Math.min(Math.abs(midY - sec.top), Math.abs(midY - sec.bottom));
      if (dist < bestDist) {
        bestDist = dist;
        bestSec = sec;
      }
    }
    item.section = bestSec;
  }

  // Identify split point before trailing footer (including state ops right before footer)
  let lastBodyIdx = -1;
  let firstFooterDrawIdx = classified.length;
  for (let i = 0; i < classified.length; i++) {
    if (classified[i].region === 'body' || classified[i].region === 'header') {
      lastBodyIdx = i;
    }
    if (classified[i].region === 'footer' && firstFooterDrawIdx === classified.length) {
      firstFooterDrawIdx = i;
    }
  }
  const footerSplitIdx = lastBodyIdx >= 0 ? Math.min(lastBodyIdx + 1, firstFooterDrawIdx) : firstFooterDrawIdx;

  // Capture active font state right before the first body statement (for overflow pages P3..PN)
  let preBodyFont = { name: '/F1', size: 10 };
  for (const item of classified) {
    if (item.region === 'body') break;
    if (item.region === 'state' && item.stmt.stateType === 'font' && item.stmt.font) {
      preBodyFont = { ...item.stmt.font };
    }
  }

  return {
    classified,
    sections,
    footerSplitIdx,
    preBodyFont,
  };
}

/**
 * Solve elastic vertical layout for all sections across Page T .. Page N onto Page T.
 * Preserves 100% original font size (scaleY = 1.0) whenever elastic whitespace allows,
 * and falls back to gentle vertical micro-scaling only for extreme multi-section overflows.
 */
function solveVerticalPacking(allSections, basePageAnalysis, metrics) {
  if (allSections.length === 0) {
    return { scaleY: 1.0 };
  }

  const firstSec = allSections[0];
  const topStart =
    firstSec.localMergeIdx === 0
      ? Math.min(basePageAnalysis.headerLineY - 6.0, firstSec.top)
      : basePageAnalysis.headerLineY - metrics.topBodyOffset;

  const comfortBottom = basePageAnalysis.footerLineY + metrics.comfortBottomOffset;
  const hardBottom = basePageAnalysis.footerLineY + metrics.hardBottomOffset;

  const naturalGaps = [];
  const comfortMinGaps = [];
  const tightMinGaps = [];

  for (let i = 0; i < allSections.length - 1; i++) {
    const curr = allSections[i];
    const next = allSections[i + 1];
    const g0 =
      curr.localMergeIdx === next.localMergeIdx
        ? Math.max(2.0, curr.bottom - next.top)
        : 13.0; // natural inter-section gap across page seam

    naturalGaps.push(g0);

    if (g0 >= 30.0) {
      // Signature blank space (~43-49pt natural)
      comfortMinGaps.push(24.0);
      tightMinGaps.push(17.5);
    } else if (g0 >= 18.0) {
      comfortMinGaps.push(8.0);
      tightMinGaps.push(5.0);
    } else {
      comfortMinGaps.push(5.0);
      tightMinGaps.push(3.5);
    }
  }

  const sumBlocks = allSections.reduce((acc, s) => acc + s.height, 0);
  const sumG0 = naturalGaps.reduce((acc, g) => acc + g, 0);
  const sumGComfortMin = comfortMinGaps.reduce((acc, g) => acc + g, 0);
  const sumGTightMin = tightMinGaps.reduce((acc, g) => acc + g, 0);

  const availComfort = topStart - comfortBottom;
  const availHard = topStart - hardBottom;

  let chosenGaps;
  let scaleY = 1.0;

  if (sumBlocks + sumG0 <= availComfort) {
    // Fits with 100% original spacing!
    chosenGaps = naturalGaps;
  } else if (sumBlocks + sumGComfortMin <= availComfort) {
    // Stage 1A: Smooth proportional whitespace compression (lands right at reference bottom margin!)
    const need = sumBlocks + sumG0 - availComfort;
    const slack = Math.max(0.01, sumG0 - sumGComfortMin);
    const t = Math.min(1.0, need / slack);
    chosenGaps = naturalGaps.map((g0, idx) => g0 - t * (g0 - comfortMinGaps[idx]));
  } else if (sumBlocks + sumGComfortMin <= availHard) {
    // Stage 1B: Fits at 100% font size using extra bottom cushion above footer line
    chosenGaps = comfortMinGaps;
  } else if (sumBlocks + sumGTightMin <= availHard) {
    // Stage 1C: Tighter gap compression, still 100% original font size (scaleY = 1.0)!
    const need = sumBlocks + sumGComfortMin - availHard;
    const slack = Math.max(0.01, sumGComfortMin - sumGTightMin);
    const t = Math.min(1.0, need / slack);
    chosenGaps = comfortMinGaps.map((gc, idx) => gc - t * (gc - tightMinGaps[idx]));
  } else {
    // Stage 2: Extreme overflow fallback -> tight gaps + gentle vertical scaleY
    chosenGaps = tightMinGaps;
    scaleY = availHard / (sumBlocks + sumGTightMin);
  }

  // Assign destination coordinates & mapping closures to each section
  let cursorY = topStart;
  for (let i = 0; i < allSections.length; i++) {
    const sec = allSections[i];
    const destTop = cursorY;
    const destHeight = sec.height * scaleY;
    const destBottom = destTop - destHeight;
    const origTop = sec.top;

    sec.destTop = destTop;
    sec.destBottom = destBottom;
    sec.mapY = y => destTop - (origTop - y) * scaleY;

    if (i < chosenGaps.length) {
      cursorY = destBottom - chosenGaps[i] * scaleY;
    }
  }

  return { scaleY };
}

/**
 * Compact a single student's pages into `outDoc` so that page count <= metrics.targetPages.
 * Returns detailed report for this student.
 */
async function processSingleStudentIntoDoc(srcDoc, outDoc, student, metrics) {
  const origCount = student.pages.length;
  const targetPages = metrics.targetPages || 2;
  const pageIndices = student.pages.map(p => p.pageIndex);

  // Copy all student pages at once so pdf-lib shares resources cleanly inside outDoc.context
  const copiedPages = await outDoc.copyPages(srcDoc, pageIndices);

  if (origCount <= targetPages) {
    for (const p of copiedPages) {
      outDoc.addPage(p);
    }
    return {
      studentName: student.studentName,
      nis: student.nis,
      kelas: student.kelas,
      originalPages: origCount,
      finalPages: origCount,
      scalePercent: 100,
      status: 'unchanged',
    };
  }

  // Add pages 1 .. (targetPages - 1) completely untouched
  for (let i = 0; i < targetPages - 1; i++) {
    outDoc.addPage(copiedPages[i]);
  }

  // Merge pages [targetPages - 1 .. origCount - 1] onto basePage = copiedPages[targetPages - 1]
  const baseIdx = targetPages - 1;
  const baseOutPage = copiedPages[baseIdx];
  outDoc.addPage(baseOutPage);

  const mergeAnalyses = student.pages.slice(baseIdx);
  const mergeOutPages = copiedPages.slice(baseIdx);

  // Merge any distinct resources from overflow pages into baseOutPage
  const resourceMaps = [null];
  for (let k = 1; k < mergeOutPages.length; k++) {
    const rMap = mergePageResources(outDoc, baseOutPage, mergeOutPages[k], `P${baseIdx + k + 1}`);
    resourceMaps.push(rMap.size > 0 ? rMap : null);
  }

  // Extract body sections from base page and all overflow pages
  const extractedPages = mergeAnalyses.map((pa, idx) => extractPageBodySections(pa, idx));
  const allSections = extractedPages.flatMap(ep => ep.sections);

  // Compute optimal elastic vertical layout
  const { scaleY } = solveVerticalPacking(allSections, mergeAnalyses[0], metrics);

  // Assemble the unified, clean content stream for baseOutPage
  const outTokens = [];

  // 1. Base page: header + body (up to footerSplitIdx)
  const baseExtracted = extractedPages[0];
  let lastHeaderIdx = -1;
  for (let i = 0; i < baseExtracted.footerSplitIdx; i++) {
    if (baseExtracted.classified[i].region === 'header') {
      lastHeaderIdx = i;
    }
  }

  for (let i = 0; i < baseExtracted.footerSplitIdx; i++) {
    const item = baseExtracted.classified[i];
    if (item.region === 'offpage' || item.region === 'footer') continue;

    if (item.region === 'header') {
      outTokens.push(...item.stmt.tokens);
    } else if (item.region === 'state') {
      if (scaleY !== 1.0 && item.stmt.stateType === 'font' && i > lastHeaderIdx) {
        outTokens.push(...transformStatementTokens(item.stmt.tokens, y => y, scaleY, null));
      } else {
        outTokens.push(...item.stmt.tokens);
      }
    } else if (item.region === 'body' && item.section) {
      outTokens.push(
        ...transformStatementTokens(item.stmt.tokens, item.section.mapY, scaleY, null)
      );
    }
  }

  // 2. Overflow pages (Page 3 .. Page N): emit ONLY their body sections + inline body states
  for (let k = 1; k < extractedPages.length; k++) {
    const ext = extractedPages[k];
    const rMap = resourceMaps[k];
    const fontName = rMap?.get(ext.preBodyFont.name) || ext.preBodyFont.name;
    const fontSize = (ext.preBodyFont.size * scaleY).toFixed(2);

    // Clean state handoff before overflow page body
    const handoffTokens = tokenizeContentStream(
      `0 Tw\n2 J\n0.57 w\n1.000 1.000 1.000 rg\nBT ${fontName} ${fontSize} Tf ET\n`
    );
    outTokens.push(...handoffTokens);

    let seenBodyOnOverflow = false;
    for (let i = 0; i < ext.footerSplitIdx; i++) {
      const item = ext.classified[i];
      if (item.region === 'body' && item.section) {
        seenBodyOnOverflow = true;
        outTokens.push(
          ...transformStatementTokens(item.stmt.tokens, item.section.mapY, scaleY, rMap)
        );
      } else if (item.region === 'state' && seenBodyOnOverflow) {
        outTokens.push(
          ...transformStatementTokens(item.stmt.tokens, y => y, scaleY, rMap)
        );
      }
    }
  }

  // 3. Base page footer (preserves "Halaman : 2" and student footer line!)
  outTokens.push(...tokenizeContentStream('0 Tw\n'));
  for (let i = baseExtracted.footerSplitIdx; i < baseExtracted.classified.length; i++) {
    const item = baseExtracted.classified[i];
    if (item.region === 'offpage') continue;
    outTokens.push(...item.stmt.tokens);
  }

  const finalStreamStr = serializeTokens(outTokens);
  setPageContentStream(outDoc, baseOutPage, finalStreamStr);

  // Clean up unattached overflow page nodes & their orphaned content streams from outDoc.context
  for (let k = 1; k < mergeOutPages.length; k++) {
    const unusedPage = mergeOutPages[k];
    const unusedContentsRef = unusedPage.node.get(PDFName.of('Contents'));
    if (unusedContentsRef) {
      outDoc.context.delete(unusedContentsRef);
    }
    if (unusedPage.ref) {
      outDoc.context.delete(unusedPage.ref);
    }
  }

  return {
    studentName: student.studentName,
    nis: student.nis,
    kelas: student.kelas,
    originalPages: origCount,
    finalPages: targetPages,
    scalePercent: Math.round(scaleY * 1000) / 10,
    status: 'compacted',
  };
}

/**
 * Process a single uploaded PDF buffer (which may contain 1 student OR an entire class of 30+ students!).
 *
 * Options:
 * - metrics: reference metrics (default 2 pages like 01_Rapor_AISYA WILFA YASHARO.pdf)
 * - splitStudents: if true and file has multiple students, also produce individual per-student PDF buffers
 */
export async function processPdfBuffer(pdfBytes, options = {}) {
  const metrics = { ...DEFAULT_REFERENCE_METRICS, ...(options.metrics || {}) };
  const splitIndividual = Boolean(options.splitStudents);

  const srcDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const totalOriginalPages = srcDoc.getPageCount();

  const analyses = [];
  for (let i = 0; i < totalOriginalPages; i++) {
    analyses.push(analyzePage(srcDoc, i));
  }

  const students = segmentStudents(analyses);
  const outDoc = await PDFDocument.create();
  outDoc.setProducer('Bot Rapikan PDF e-Rapor (100% Vector Ori)');

  const studentReports = [];
  const individualFiles = [];

  for (let idx = 0; idx < students.length; idx++) {
    const st = students[idx];
    const report = await processSingleStudentIntoDoc(srcDoc, outDoc, st, metrics);
    studentReports.push(report);

    if (splitIndividual && students.length > 1) {
      const singleDoc = await PDFDocument.create();
      singleDoc.setProducer('Bot Rapikan PDF e-Rapor (100% Vector Ori)');
      await processSingleStudentIntoDoc(srcDoc, singleDoc, st, metrics);
      const singleBytes = await singleDoc.save();
      const numPrefix = String(idx + 1).padStart(2, '0');
      const safeName = (st.studentName || `Siswa_${numPrefix}`).replace(/[<>:"/\\|?*]+/g, '').trim();
      individualFiles.push({
        fileName: `${numPrefix}_Rapor_${safeName}.pdf`,
        studentName: st.studentName,
        nis: st.nis,
        bytes: singleBytes,
      });
    }
  }

  const outputBytes = await outDoc.save();

  return {
    outputBytes,
    originalPages: totalOriginalPages,
    finalPages: outDoc.getPageCount(),
    studentCount: students.length,
    compactedCount: studentReports.filter(r => r.status === 'compacted').length,
    unchangedCount: studentReports.filter(r => r.status === 'unchanged').length,
    students: studentReports,
    individualFiles,
  };
}

/**
 * Merge multiple processed PDF buffers into a single combined class PDF (ready for duplex or mass printing!).
 * Supports optional page filtering:
 * - filter: 'all' (default) | 'odd' (Halaman 1, 3, ...) | 'even' (Halaman 2, 4, ...)
 * - reverse: true to reverse final page order (helpful for manual duplex printing)
 */
export async function mergePdfBuffers(buffers, options = {}) {
  const filter = options.filter || 'all';
  const reverse = Boolean(options.reverse);

  const merged = await PDFDocument.create();
  merged.setProducer('Bot Rapikan PDF e-Rapor (Print Massal Siap Cetak)');

  const collected = [];
  for (const buf of buffers) {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    const indices = doc.getPageIndices().filter(idx => {
      const pageNo = idx + 1;
      if (filter === 'odd') return pageNo % 2 === 1;
      if (filter === 'even') return pageNo % 2 === 0;
      return true;
    });
    if (indices.length > 0) {
      collected.push({ doc, indices });
    }
  }

  const allPages = [];
  for (const item of collected) {
    const pages = await merged.copyPages(item.doc, item.indices);
    for (const p of pages) {
      allPages.push(p);
    }
  }

  if (reverse) {
    allPages.reverse();
  }

  for (const p of allPages) {
    merged.addPage(p);
  }

  return merged.save();
}
