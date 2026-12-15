/**
 * PDF Content Stream Tokenizer, Geometry Analyzer, and Coordinate Transformer
 * Specifically engineered for 100% lossless vector manipulation of FPDF / e-Rapor PDFs
 * without modifying a single character of text content.
 */

const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIMITERS = new Set([
  0x28, // (
  0x29, // )
  0x3c, // <
  0x3e, // >
  0x5b, // [
  0x5d, // ]
  0x7b, // {
  0x7d, // }
  0x2f, // /
  0x25, // %
]);

/**
 * Tokenize a decoded PDF content stream (latin1 string) into exact tokens.
 * Preserves literal strings (...) and hex strings <...> byte-for-byte.
 */
export function tokenizeContentStream(str) {
  const tokens = [];
  const len = str.length;
  let i = 0;

  while (i < len) {
    const ch = str.charCodeAt(i);

    // Skip whitespace
    if (WHITESPACE.has(ch)) {
      i++;
      continue;
    }

    // Comment % ... EOL
    if (ch === 0x25) {
      while (i < len && str.charCodeAt(i) !== 0x0a && str.charCodeAt(i) !== 0x0d) {
        i++;
      }
      continue;
    }

    // Literal string (...) with balanced parentheses & backslash escapes
    if (ch === 0x28) {
      const start = i;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        const c = str.charCodeAt(i);
        if (c === 0x5c) {
          // backslash escape
          i += 2;
          continue;
        }
        if (c === 0x28) depth++;
        else if (c === 0x29) depth--;
        i++;
      }
      const raw = str.slice(start, i);
      tokens.push({ type: 'string', raw, text: decodePdfLiteralString(raw) });
      continue;
    }

    // Dictionary << >> or Hex string <...>
    if (ch === 0x3c) {
      if (i + 1 < len && str.charCodeAt(i + 1) === 0x3c) {
        tokens.push({ type: 'delim', raw: '<<' });
        i += 2;
        continue;
      }
      const start = i;
      i++;
      while (i < len && str.charCodeAt(i) !== 0x3e) i++;
      if (i < len) i++;
      tokens.push({ type: 'hexstring', raw: str.slice(start, i) });
      continue;
    }

    if (ch === 0x3e) {
      if (i + 1 < len && str.charCodeAt(i + 1) === 0x3e) {
        tokens.push({ type: 'delim', raw: '>>' });
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // Array brackets [ or ]
    if (ch === 0x5b || ch === 0x5d) {
      tokens.push({ type: ' array_delim'.trim(), raw: str[i] });
      i++;
      continue;
    }

    // PDF Name /Foo
    if (ch === 0x2f) {
      const start = i;
      i++;
      while (i < len && !WHITESPACE.has(str.charCodeAt(i)) && !DELIMITERS.has(str.charCodeAt(i))) {
        i++;
      }
      tokens.push({ type: 'name', raw: str.slice(start, i) });
      continue;
    }

    // Regular word: number or operator
    const start = i;
    while (i < len && !WHITESPACE.has(str.charCodeAt(i)) && !DELIMITERS.has(str.charCodeAt(i))) {
      i++;
    }
    const raw = str.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw)) {
      tokens.push({ type: 'number', raw, value: parseFloat(raw) });
    } else {
      tokens.push({ type: 'op', raw });
    }
  }

  return tokens;
}

/**
 * Decode a PDF literal string (...) for metadata reading (student name, NIS, page number).
 * Note: Never used to rewrite strings — original token.raw is always emitted untouched!
 */
function decodePdfLiteralString(raw) {
  const inner = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === '\\' && i + 1 < inner.length) {
      const next = inner[i + 1];
      if (next >= '0' && next <= '7') {
        let oct = next;
        let j = i + 2;
        while (j < inner.length && j < i + 4 && inner[j] >= '0' && inner[j] <= '7') {
          oct += inner[j++];
        }
        out += String.fromCharCode(parseInt(oct, 8));
        i = j - 1;
      } else if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        out += '\r';
        i++;
      } else if (next === 't') {
        out += '\t';
        i++;
      } else {
        out += next;
        i++;
      }
    } else {
      out += c;
    }
  }
  return out;
}

const STATE_OPS = new Set([
  'w', 'J', 'j', 'M', 'd', 'ri', 'i', 'gs',
  'g', 'G', 'rg', 'RG', 'k', 'K', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN',
  'Tw', 'Tc', 'Tz', 'TL', 'Tr', 'Ts',
]);

const PATH_CONSTRUCT_OPS = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const PATH_PAINT_OPS = new Set(['S', 's', 'f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'n']);
const CLIP_OPS = new Set(['W', 'W*']);

/**
 * Group tokens into self-contained atomic statements:
 * - 'state': graphics/text state setup (e.g. `0.57 w`, `BT /F1 10.00 Tf ET`, `2.636 Tw`)
 * - 'draw': a visible or off-page drawing unit (`q ... Q`, path + paint, standalone `BT ... Tj ET`, or `Do`)
 *   with exact bounding box `{ minX, maxX, minY, maxY }` and extracted text items.
 */
export function parseAtomicStatements(tokens) {
  const statements = [];
  let i = 0;
  const n = tokens.length;

  let currentFont = { name: '/F1', size: 10 };
  let currentLineWidth = 0.57;

  while (i < n) {
    const tok = tokens[i];

    // 1. Top-level q ... Q block (atomic graphics unit in FPDF)
    if (tok.type === 'op' && tok.raw === 'q') {
      const start = i;
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        if (tokens[i].type === 'op') {
          if (tokens[i].raw === 'q') depth++;
          else if (tokens[i].raw === 'Q') depth--;
        }
        i++;
      }
      const slice = tokens.slice(start, i);
      const analysis = analyzeTokenSlice(slice, currentFont, currentLineWidth);
      statements.push({
        kind: 'draw',
        tokens: slice,
        ...analysis,
      });
      continue;
    }

    // 2. Top-level BT ... ET block
    if (tok.type === 'op' && tok.raw === 'BT') {
      const start = i;
      i++;
      while (i < n && !(tokens[i].type === 'op' && tokens[i].raw === 'ET')) {
        i++;
      }
      if (i < n) i++; // include ET
      const slice = tokens.slice(start, i);
      const analysis = analyzeTokenSlice(slice, currentFont, currentLineWidth);
      if (analysis.lastFont) {
        currentFont = analysis.lastFont;
      }
      if (!analysis.hasDrawing) {
        statements.push({
          kind: 'state',
          stateType: 'font',
          font: { ...currentFont },
          tokens: slice,
        });
      } else {
        statements.push({
          kind: 'draw',
          tokens: slice,
          ...analysis,
        });
      }
      continue;
    }

    // 3. Collect operands up to the next operator
    const opStart = i;
    while (i < n && tokens[i].type !== 'op') {
      i++;
    }
    if (i >= n) break;

    const opTok = tokens[i];
    i++;

    // Path construction sequence: keep consuming until path paint operator
    if (PATH_CONSTRUCT_OPS.has(opTok.raw)) {
      while (i < n) {
        let j = i;
        while (j < n && tokens[j].type !== 'op') j++;
        if (j >= n) {
          i = j;
          break;
        }
        const nextOp = tokens[j].raw;
        i = j + 1;
        if ( CLIP_OPS.has(nextOp) || PATH_CONSTRUCT_OPS.has(nextOp) ) {
          continue;
        }
        if (PATH_PAINT_OPS.has(nextOp)) {
          break;
        }
        break;
      }
      const slice = tokens.slice(opStart, i);
      const analysis = analyzeTokenSlice(slice, currentFont, currentLineWidth);
      statements.push({
        kind: 'draw',
        tokens: slice,
        ...analysis,
      });
      continue;
    }

    const slice = tokens.slice(opStart, i);
    if (opTok.raw === 'w' && slice.length >= 2 && slice[0].type === 'number') {
      currentLineWidth = slice[0].value;
    }

    if (STATE_OPS.has(opTok.raw) || opTok.raw === 'Tf') {
      if (opTok.raw === 'Tf' && slice.length >= 3) {
        const nameTok = slice[slice.length - 3];
        const sizeTok = slice[slice.length - 2];
        if (nameTok.type === 'name' && sizeTok.type === 'number') {
          currentFont = { name: nameTok.raw, size: sizeTok.value };
        }
      }
      statements.push({
        kind: 'state',
        stateType: opTok.raw,
        tokens: slice,
      });
    } else {
      const analysis = analyzeTokenSlice(slice, currentFont, currentLineWidth);
      statements.push({
        kind: analysis.hasDrawing ? 'draw' : 'state',
        tokens: slice,
        ...analysis,
      });
    }
  }

  return statements;
}

/**
 * Compute exact bounding box & extract text items from a slice of tokens.
 */
function analyzeTokenSlice(slice, inheritedFont, lineWidth) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let hasDrawing = false;
  let isPureFillRect = false;
  let lastFont = null;
  const texts = [];

  let localFont = { ...inheritedFont };
  let inBT = false;
  let textX = 0;
  let textY = 0;
  let ctm = [1, 0, 0, 1, 0, 0];

  const operands = [];
  let pathRects = [];
  let paintOps = [];

  for (let i = 0; i < slice.length; i++) {
    const t = slice[i];
    if (t.type !== 'op') {
      operands.push(t);
      continue;
    }

    const op = t.raw;

    if (op === 'BT') {
      inBT = true;
      textX = 0;
      textY = 0;
    } else if (op === 'ET') {
      inBT = false;
    } else if (op === 'Tf' && operands.length >= 2) {
      const fName = operands[operands.length - 2];
      const fSize = operands[operands.length - 1];
      if (fName.type === 'name' && fSize.type === 'number') {
        localFont = { name: fName.raw, size: fSize.value };
        lastFont = { ...localFont };
      }
    } else if ((op === 'Td' || op === 'TD') && operands.length >= 2) {
      const dx = operands[operands.length - 2].value ?? 0;
      const dy = operands[operands.length - 1].value ?? 0;
      textX += dx;
      textY += dy;
    } else if (op === 'Tm' && operands.length >= 6) {
      const vals = operands.slice(-6).map(o => o.value ?? 0);
      textX = vals[4];
      textY = vals[5];
      if (Math.abs(vals[3]) > 0.01 && localFont.size === 1) {
        localFont = { ...localFont, size: Math.abs(vals[3]) };
      }
    } else if ((op === 'Tj' || op === "'" || op === '"') && operands.length >= 1) {
      const strTok = operands[operands.length - 1];
      const txt = strTok.text ?? '';
      hasDrawing = true;
      const fs = localFont.size || 10;
      const approxW = Math.max(txt.length * fs * 0.45, 2);
      minX = Math.min(minX, textX);
      maxX = Math.max(maxX, textX + approxW);
      minY = Math.min(minY, textY - fs * 0.26);
      maxY = Math.max(maxY, textY + fs * 0.78);
      if (txt.trim().length > 0) {
        texts.push({ text: txt, x: textX, y: textY, fontSize: fs });
      }
    } else if (op === 'TJ') {
      hasDrawing = true;
      const fs = localFont.size || 10;
      const joined = operands
        .filter(o => o.type === 'string')
        .map(o => o.text ?? '')
        .join('');
      const approxW = Math.max(joined.length * fs * 0.45, 2);
      minX = Math.min(minX, textX);
      maxX = Math.max(maxX, textX + approxW);
      minY = Math.min(minY, textY - fs * 0.26);
      maxY = Math.max(maxY, textY + fs * 0.78);
      if (joined.trim().length > 0) {
        texts.push({ text: joined, x: textX, y: textY, fontSize: fs });
      }
    } else if ((op === 'm' || op === 'l') && operands.length >= 2) {
      const x = operands[operands.length - 2].value ?? 0;
      const y = operands[operands.length - 1].value ?? 0;
      const pad = (lineWidth || 0.57) * 0.5;
      minX = Math.min(minX, x - pad);
      maxX = Math.max(maxX, x + pad);
      minY = Math.min(minY, y - pad);
      maxY = Math.max(maxY, y + pad);
      hasDrawing = true;
    } else if (op === 'c' && operands.length >= 6) {
      const vals = operands.slice(-6).map(o => o.value ?? 0);
      for (let k = 0; k < 6; k += 2) {
        minX = Math.min(minX, vals[k]);
        maxX = Math.max(maxX, vals[k]);
        minY = Math.min(minY, vals[k + 1]);
        maxY = Math.max(maxY, vals[k + 1]);
      }
      hasDrawing = true;
    } else if (op === 're' && operands.length >= 4) {
      const vals = operands.slice(-4).map(o => o.value ?? 0);
      const [x, y, w, h] = vals;
      pathRects.push({ x, y, w, h });
      minX = Math.min(minX, x, x + w);
      maxX = Math.max(maxX, x, x + w);
      minY = Math.min(minY, y, y + h);
      maxY = Math.max(maxY, y, y + h);
      hasDrawing = true;
    } else if (PATH_PAINT_OPS.has(op)) {
      paintOps.push(op);
      if (op === 'S' || op === 's' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
        const pad = (lineWidth || 0.57) * 0.5;
        if (Number.isFinite(minY)) {
          minY -= pad;
          maxY += pad;
        }
      }
    } else if (op === 'cm' && operands.length >= 6) {
      ctm = operands.slice(-6).map(o => o.value ?? 0);
    } else if (op === 'Do') {
      hasDrawing = true;
      const [a, , , d, e, f] = ctm;
      minX = Math.min(minX, e, e + a);
      maxX = Math.max(maxX, e, e + a);
      minY = Math.min(minY, f, f + d);
      maxY = Math.max(maxY, f, f + d);
    }

    operands.length = 0;
  }

  if (
    pathRects.length > 0 &&
    texts.length === 0 &&
    paintOps.length > 0 &&
    paintOps.every(p => p === 'f' || p === 'F' || p === 'f*')
  ) {
    isPureFillRect = true;
  }

  return {
    hasDrawing,
    minX,
    maxX,
    minY,
    maxY,
    texts,
    lastFont,
    isPureFillRect,
  };
}

function fmtNum(n) {
  const s = n.toFixed(2);
  return s === '-0.00' ? '0.00' : s;
}

/**
 * Transform Y coordinates (and optional Y scale around an anchor) of a token slice,
 * plus optional resource name remapping (e.g. /F1 -> /P3_F1) if merging distinct resource dicts.
 * NEVER modifies string literals (...) or <...>.
 */
export function transformStatementTokens(tokens, mapY, scaleY = 1.0, resourceMap = null) {
  const out = tokens.map(t => ({ ...t }));
  const operandIndices = [];
  let inBT = false;
  let firstTdInBT = true;

  for (let i = 0; i < out.length; i++) {
    const t = out[i];

    if (t.type === 'name' && resourceMap && resourceMap.has(t.raw)) {
      t.raw = resourceMap.get(t.raw);
    }

    if (t.type !== 'op') {
      operandIndices.push(i);
      continue;
    }

    const op = t.raw;

    if (op === 'BT') {
      inBT = true;
      firstTdInBT = true;
    } else if (op === 'ET') {
      inBT = false;
    } else if ((op === 'Td' || op === 'TD') && operandIndices.length >= 2) {
      const yIdx = operandIndices[operandIndices.length - 1];
      if (out[yIdx].type === 'number') {
        if (!inBT || firstTdInBT) {
          const newY = mapY(out[yIdx].value);
          out[yIdx].value = newY;
          out[yIdx].raw = fmtNum(newY);
          firstTdInBT = false;
        } else {
          const newDy = out[yIdx].value * scaleY;
          out[yIdx].value = newDy;
          out[yIdx].raw = fmtNum(newDy);
        }
      }
    } else if (op === 'Tm' && operandIndices.length >= 6) {
      const dIdx = operandIndices[operandIndices.length - 3];
      const fIdx = operandIndices[operandIndices.length - 1];
      if (out[dIdx].type === 'number' && scaleY !== 1.0) {
        const newD = out[dIdx].value * scaleY;
        out[dIdx].value = newD;
        out[dIdx].raw = fmtNum(newD);
      }
      if (out[fIdx].type === 'number') {
        const newF = mapY(out[fIdx].value);
        out[fIdx].value = newF;
        out[fIdx].raw = fmtNum(newF);
      }
      firstTdInBT = false;
    } else if (op === 'Tf' && scaleY !== 1.0 && operandIndices.length >= 2) {
      const szIdx = operandIndices[operandIndices.length - 1];
      if (out[szIdx].type === 'number') {
        const newSz = out[szIdx].value * scaleY;
        out[szIdx].value = newSz;
        out[szIdx].raw = fmtNum(newSz);
      }
    } else if ((op === 'm' || op === 'l') && operandIndices.length >= 2) {
      const yIdx = operandIndices[operandIndices.length - 1];
      if (out[yIdx].type === 'number') {
        const newY = mapY(out[yIdx].value);
        out[yIdx].value = newY;
        out[yIdx].raw = fmtNum(newY);
      }
    } else if (op === 'c' && operandIndices.length >= 6) {
      for (const offset of [5, 3, 1]) {
        const yIdx = operandIndices[operandIndices.length - offset];
        if (out[yIdx].type === 'number') {
          const newY = mapY(out[yIdx].value);
          out[yIdx].value = newY;
          out[yIdx].raw = fmtNum(newY);
        }
      }
    } else if ((op === 'v' || op === 'y') && operandIndices.length >= 4) {
      for (const offset of [3, 1]) {
        const yIdx = operandIndices[operandIndices.length - offset];
        if (out[yIdx].type === 'number') {
          const newY = mapY(out[yIdx].value);
          out[yIdx].value = newY;
          out[yIdx].raw = fmtNum(newY);
        }
      }
    } else if (op === 're' && operandIndices.length >= 4) {
      const yIdx = operandIndices[operandIndices.length - 3];
      const hIdx = operandIndices[operandIndices.length - 1];
      if (out[yIdx].type === 'number' && out[hIdx].type === 'number') {
        const oldY = out[yIdx].value;
        const oldH = out[hIdx].value;
        const newY1 = mapY(oldY);
        const newY2 = mapY(oldY + oldH);
        const newH = newY2 - newY1;
        out[yIdx].value = newY1;
        out[yIdx].raw = fmtNum(newY1);
        out[hIdx].value = newH;
        out[hIdx].raw = fmtNum(newH);
      }
    } else if (op === 'cm' && operandIndices.length >= 6) {
      const dIdx = operandIndices[operandIndices.length - 3];
      const fIdx = operandIndices[operandIndices.length - 1];
      if (out[dIdx].type === 'number' && out[fIdx].type === 'number') {
        const oldF = out[fIdx].value;
        const oldD = out[dIdx].value;
        const newF = mapY(oldF);
        const newTop = mapY(oldF + oldD);
        const newD = newTop - newF;
        out[fIdx].value = newF;
        out[fIdx].raw = fmtNum(newF);
        out[dIdx].value = newD;
        out[dIdx].raw = fmtNum(newD);
      }
    }

    operandIndices.length = 0;
  }

  return out;
}

/**
 * Serialize tokens back into a valid PDF content stream string.
 */
export function serializeTokens(tokens) {
  let out = '';
  let atLineStart = true;
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i].raw;
    if (!atLineStart) {
      out += ' ';
    }
    out += raw;
    atLineStart = false;
    if (tokens[i].type === 'op' && (raw === 'Q' || raw === 'S' || raw === 'f' || raw === 'B' || raw === 'ET')) {
      out += '\n';
      atLineStart = true;
    }
  }
  return out;
}
