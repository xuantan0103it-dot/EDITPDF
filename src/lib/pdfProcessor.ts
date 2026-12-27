import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { deflate, inflate } from 'pako';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
} from 'pdf-lib';
import type {
  ManualRegionEdit,
  PageRepairReport,
  PageStructureSummary,
  PdfStructureInfo,
  ProcessingProgress,
  RepairOptions,
} from '../types/pdfRepair';
import { repairInWorker } from './repairPool';
import type { ImageRepairStats } from './imageRepair';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// pdf.js 6 cần các tệp này để đọc ảnh JPEG 2000, JBIG2 và phông không nhúng. Bản web không khai báo nên bỏ sót các trang đó.
const openWithPdfJs = (bytes: Uint8Array) =>
  pdfjsLib.getDocument({
    data: bytes.slice(),
    wasmUrl: '/pdfjs/wasm/',
    cMapUrl: '/pdfjs/cmaps/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
  });

function extractPdfVersion(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 16));
  const match = head.match(/%PDF-(\d+\.\d+)/);
  return match ? match[1] : '1.7';
}

function decodeStreamBytes(stream: PDFRawStream): Uint8Array {
  const filterObj = stream.dict.get(PDFName.of('Filter'));
  const filterName =
    filterObj instanceof PDFName
      ? filterObj.asString()
      : filterObj instanceof PDFArray && filterObj.size() > 0
        ? filterObj.get(0).toString()
        : '';

  if (filterName === '/FlateDecode') {
    try {
      return inflate(stream.contents);
    } catch {
      return stream.contents;
    }
  }
  return stream.contents;
}

function parseXmpPdfA(xmpText: string): { isPdfA: boolean; conformance: string | null } {
  const partMatch =
    xmpText.match(/<pdfaid:part[^>]*>(\d+)<\/pdfaid:part>/i) ||
    xmpText.match(/pdfaid:part=["'](\d+)["']/i);
  const confMatch =
    xmpText.match(/<pdfaid:conformance[^>]*>([A-Za-z]+)<\/pdfaid:conformance>/i) ||
    xmpText.match(/pdfaid:conformance=["']([A-Za-z]+)["']/i);

  if (partMatch) {
    const part = partMatch[1];
    const conf = confMatch ? confMatch[1].toLowerCase() : 'b';
    return { isPdfA: true, conformance: `PDF/A-${part}${conf}` };
  }
  return { isPdfA: false, conformance: null };
}

interface XObjectEntry {
  name: string;
  ref: PDFRef;
  stream: PDFRawStream;
}

function collectPageImageXObjects(
  pdfDoc: PDFDocument,
  resources: PDFDict | undefined,
  seenRefs: Set<string>,
  out: XObjectEntry[]
): void {
  if (!resources) return;
  const xObjDictRaw = resources.lookup(PDFName.of('XObject'));
  if (!(xObjDictRaw instanceof PDFDict)) return;

  for (const [key, val] of xObjDictRaw.entries()) {
    const ref = val instanceof PDFRef ? val : null;
    const obj = pdfDoc.context.lookup(val);
    if (!(obj instanceof PDFRawStream)) continue;

    const subtype = obj.dict.get(PDFName.of('Subtype'));
    if (subtype?.toString() === '/Image') {
      // Skip explicit 1-bit stencil image masks
      const isMask = obj.dict.get(PDFName.of('ImageMask'));
      if (isMask?.toString() === 'true') continue;

      const wObj = obj.dict.get(PDFName.of('Width'));
      const hObj = obj.dict.get(PDFName.of('Height'));
      const w = wObj instanceof PDFNumber ? wObj.asNumber() : 0;
      const h = hObj instanceof PDFNumber ? hObj.asNumber() : 0;
      if (w < 64 || h < 64) continue;

      if (ref) {
        const tag = ref.toString();
        if (seenRefs.has(tag)) continue;
        seenRefs.add(tag);
        out.push({ name: key.asString().replace(/^\//, ''), ref, stream: obj });
      }
    } else if (subtype?.toString() === '/Form') {
      const formRes = obj.dict.lookup(PDFName.of('Resources'));
      if (formRes instanceof PDFDict) {
        collectPageImageXObjects(pdfDoc, formRes, seenRefs, out);
      }
    }
  }
}

export async function inspectPdfStructure(
  bytes: Uint8Array,
  fileName: string
): Promise<PdfStructureInfo> {
  const pdfVersion = extractPdfVersion(bytes);
  const pdfDoc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true }).catch(() => {
    throw new Error('Không đọc được tệp PDF này. Tệp có thể bị hỏng hoặc không phải PDF.');
  });
  // pdf-lib không giải mã được: ghi lại sẽ ra trang trắng, nên từ chối thay vì làm hỏng file.
  if (pdfDoc.isEncrypted) {
    throw new Error('Tệp PDF này có đặt mật khẩu hoặc khóa quyền chỉnh sửa. Hãy bỏ khóa (ví dụ in lại ra PDF) rồi mở lại.');
  }

  let isPdfA = false;
  let pdfAConformance: string | null = null;
  let hasXmpMetadata = false;

  const metadataRaw = pdfDoc.catalog.lookup(PDFName.of('Metadata'));
  if (metadataRaw instanceof PDFRawStream) {
    hasXmpMetadata = true;
    const xmpBytes = decodeStreamBytes(metadataRaw);
    const xmpText = new TextDecoder('utf-8', { fatal: false }).decode(xmpBytes);
    const parsed = parseXmpPdfA(xmpText);
    isPdfA = parsed.isPdfA;
    pdfAConformance = parsed.conformance;
  }

  let hasOutputIntents = false;
  let outputIntentCondition: string | null = null;
  const outputIntents = pdfDoc.catalog.lookup(PDFName.of('OutputIntents'));
  if (outputIntents instanceof PDFArray && outputIntents.size() > 0) {
    hasOutputIntents = true;
    const firstIntent = outputIntents.lookup(0);
    if (firstIntent instanceof PDFDict) {
      const cond =
        firstIntent.get(PDFName.of('OutputConditionIdentifier')) ||
        firstIntent.get(PDFName.of('OutputCondition'));
      if (cond) {
        outputIntentCondition = cond.toString().replace(/^\(|\)$/g, '');
      }
    }
  }

  const hasMarkInfo = pdfDoc.catalog.has(PDFName.of('MarkInfo'));
  const hasStructTree = pdfDoc.catalog.has(PDFName.of('StructTreeRoot'));

  const loadingTask = openWithPdfJs(bytes);
  const jsPdf = await loadingTask.promise;

  const libPages = pdfDoc.getPages();
  const pages: PageStructureSummary[] = [];
  let ocrPageCount = 0;
  let totalOcrChars = 0;

  try {
    for (let i = 1; i <= jsPdf.numPages; i++) {
      const jsPage = await jsPdf.getPage(i);
      const viewport = jsPage.getViewport({ scale: 1 });
      const textContent = await jsPage.getTextContent();
      const rawText = textContent.items
        .map((it) => ('str' in it ? it.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const hasOcrText = rawText.length > 0;
      if (hasOcrText) {
        ocrPageCount++;
        totalOcrChars += rawText.length;
      }

      const libPage = libPages[i - 1];
      const xObjs: XObjectEntry[] = [];
      if (libPage) {
        collectPageImageXObjects(pdfDoc, libPage.node.Resources(), new Set(), xObjs);
      }

      pages.push({
        pageNumber: i,
        widthPts: Math.round(viewport.width),
        heightPts: Math.round(viewport.height),
        rotation: jsPage.rotate || 0,
        hasOcrText,
        ocrCharCount: rawText.length,
        ocrSample: rawText.slice(0, 140),
        imageCount: xObjs.length,
      });
    }
  } finally {
    await loadingTask.destroy();
  }

  return {
    fileName,
    fileSizeBytes: bytes.byteLength,
    pdfVersion,
    pageCount: pages.length,
    isPdfA,
    pdfAConformance,
    hasXmpMetadata,
    hasOutputIntents,
    outputIntentCondition,
    hasMarkInfo,
    hasStructTree,
    ocrPageCount,
    totalOcrChars,
    pages,
  };
}

function getStreamFilterNames(dict: PDFDict): string[] {
  const f = dict.get(PDFName.of('Filter'));
  if (!f) return [];
  if (f instanceof PDFName) return [f.asString()];
  if (f instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < f.size(); i++) {
      out.push(f.get(i).toString());
    }
    return out;
  }
  return [f.toString()];
}

function getColorSpaceInfo(
  pdfDoc: PDFDocument,
  dict: PDFDict
): { kind: 'gray' | 'rgb' | 'other'; channels: number; rawObj: ReturnType<PDFDict['get']> } {
  const rawObj = dict.get(PDFName.of('ColorSpace'));
  const resolved = dict.lookup(PDFName.of('ColorSpace'));

  if (resolved instanceof PDFName) {
    const name = resolved.asString();
    if (name === '/DeviceGray' || name === '/CalGray') {
      return { kind: 'gray', channels: 1, rawObj };
    }
    if (name === '/DeviceRGB' || name === '/CalRGB') {
      return { kind: 'rgb', channels: 3, rawObj };
    }
    return { kind: 'other', channels: 4, rawObj };
  }

  if (resolved instanceof PDFArray && resolved.size() >= 2) {
    const csType = resolved.get(0).toString();
    if (csType === '/ICCBased') {
      const profileObj = pdfDoc.context.lookup(resolved.get(1));
      if (profileObj instanceof PDFRawStream) {
        const nObj = profileObj.dict.get(PDFName.of('N'));
        const n = nObj instanceof PDFNumber ? nObj.asNumber() : 3;
        if (n === 1) return { kind: 'gray', channels: 1, rawObj };
        if (n === 3) return { kind: 'rgb', channels: 3, rawObj };
      }
    } else if (csType === '/CalGray') {
      return { kind: 'gray', channels: 1, rawObj };
    } else if (csType === '/CalRGB') {
      return { kind: 'rgb', channels: 3, rawObj };
    }
  }

  return { kind: 'other', channels: 3, rawObj };
}

async function decodeJpegToRgba(
  jpegBytes: Uint8Array,
  expectedW: number,
  expectedH: number
): Promise<Uint8ClampedArray> {
  const copy = new Uint8Array(jpegBytes.byteLength);
  copy.set(jpegBytes);
  const blob = new Blob([copy], { type: 'image/jpeg' });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = expectedW || bitmap.width;
  canvas.height = expectedH || bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

async function decodeStreamViaPdfJs(
  jsPage: pdfjsLib.PDFPageProxy,
  preferredName: string,
  targetW: number,
  targetH: number
): Promise<Uint8ClampedArray | null> {
  const opList = await jsPage.getOperatorList();
  const imageNames: string[] = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    if (fn === pdfjsLib.OPS.paintImageXObject || fn === pdfjsLib.OPS.paintImageXObjectRepeat) {
      const name = opList.argsArray[i]?.[0];
      if (typeof name === 'string') imageNames.push(name);
    }
  }

  // Trigger pdf.js rendering onto a 1px or native offscreen canvas ONLY if objs aren't populated yet
  const candidateNames = imageNames.includes(preferredName)
    ? [preferredName, ...imageNames.filter((n) => n !== preferredName)]
    : imageNames;

  // Ensure objects are decoded by checking page.objs; if not yet resolved, render once
  let needsRender = false;
  for (const name of candidateNames) {
    if (!jsPage.objs.has(name)) {
      needsRender = true;
      break;
    }
  }

  if (needsRender) {
    const vp = jsPage.getViewport({ scale: 0.25 });
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(vp.width));
    c.height = Math.max(1, Math.round(vp.height));
    const ctx = c.getContext('2d')!;
    await jsPage.render({ canvasContext: ctx, viewport: vp, canvas: c }).promise;
  }

  for (const name of candidateNames) {
    if (!jsPage.objs.has(name)) continue;
    const imgObj = jsPage.objs.get(name) as
      | {
          width: number;
          height: number;
          data?: Uint8Array | Uint8ClampedArray;
          kind?: number;
          bitmap?: ImageBitmap;
        }
      | undefined;
    if (!imgObj) continue;
    if (imgObj.width !== targetW || imgObj.height !== targetH) continue;

    if (imgObj.bitmap) {
      const c = document.createElement('canvas');
      c.width = targetW;
      c.height = targetH;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(imgObj.bitmap, 0, 0, targetW, targetH);
      return ctx.getImageData(0, 0, targetW, targetH).data;
    }

    if (imgObj.data) {
      const totalPx = targetW * targetH;
      const out = new Uint8ClampedArray(totalPx * 4);
      if (imgObj.data.length === totalPx * 4) {
        out.set(imgObj.data);
        return out;
      }
      if (imgObj.data.length === totalPx * 3) {
        for (let p = 0; p < totalPx; p++) {
          out[p * 4] = imgObj.data[p * 3];
          out[p * 4 + 1] = imgObj.data[p * 3 + 1];
          out[p * 4 + 2] = imgObj.data[p * 3 + 2];
          out[p * 4 + 3] = 255;
        }
        return out;
      }
      if (imgObj.data.length === totalPx) {
        for (let p = 0; p < totalPx; p++) {
          const v = imgObj.data[p];
          out[p * 4] = v;
          out[p * 4 + 1] = v;
          out[p * 4 + 2] = v;
          out[p * 4 + 3] = 255;
        }
        return out;
      }
    }
  }

  return null;
}

async function decodeImageXObject(
  pdfDoc: PDFDocument,
  stream: PDFRawStream,
  xObjName: string,
  jsPage: pdfjsLib.PDFPageProxy
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray } | null> {
  const wObj = stream.dict.get(PDFName.of('Width'));
  const hObj = stream.dict.get(PDFName.of('Height'));
  const width = wObj instanceof PDFNumber ? wObj.asNumber() : 0;
  const height = hObj instanceof PDFNumber ? hObj.asNumber() : 0;
  if (width <= 0 || height <= 0) return null;

  const filters = getStreamFilterNames(stream.dict);
  const csInfo = getColorSpaceInfo(pdfDoc, stream.dict);
  const bpcObj = stream.dict.get(PDFName.of('BitsPerComponent'));
  const bpc = bpcObj instanceof PDFNumber ? bpcObj.asNumber() : 8;
  const hasDecode = stream.dict.has(PDFName.of('Decode'));
  const hasDecodeParms = stream.dict.has(PDFName.of('DecodeParms'));

  // Fast path 1: Standard JPEG (/DCTDecode)
  if (
    filters.length === 1 &&
    filters[0] === '/DCTDecode' &&
    !hasDecode &&
    (csInfo.kind === 'rgb' || csInfo.kind === 'gray')
  ) {
    try {
      const rgba = await decodeJpegToRgba(stream.contents, width, height);
      return { width, height, rgba };
    } catch {
      // Fallback to pdf.js decoder below
    }
  }

  // Fast path 2: Standard FlateDecode 8-bit RGB or Gray without predictor
  if (
    filters.length === 1 &&
    filters[0] === '/FlateDecode' &&
    bpc === 8 &&
    !hasDecodeParms &&
    !hasDecode &&
    (csInfo.kind === 'rgb' || csInfo.kind === 'gray')
  ) {
    try {
      const raw = inflate(stream.contents);
      const totalPx = width * height;
      const rgba = new Uint8ClampedArray(totalPx * 4);
      if (csInfo.kind === 'rgb' && raw.length >= totalPx * 3) {
        for (let p = 0; p < totalPx; p++) {
          rgba[p * 4] = raw[p * 3];
          rgba[p * 4 + 1] = raw[p * 3 + 1];
          rgba[p * 4 + 2] = raw[p * 3 + 2];
          rgba[p * 4 + 3] = 255;
        }
        return { width, height, rgba };
      }
      if (csInfo.kind === 'gray' && raw.length >= totalPx) {
        for (let p = 0; p < totalPx; p++) {
          const v = raw[p];
          rgba[p * 4] = v;
          rgba[p * 4 + 1] = v;
          rgba[p * 4 + 2] = v;
          rgba[p * 4 + 3] = 255;
        }
        return { width, height, rgba };
      }
    } catch {
      // Fallback to pdf.js
    }
  }

  // Universal fallback: pdf.js decodes JPX, JBIG2, CCITT Fax, Indexed, CMYK, Predictor, etc.
  const rgba = await decodeStreamViaPdfJs(jsPage, xObjName, width, height);
  if (!rgba) return null;
  return { width, height, rgba };
}

async function encodeRgbaToJpeg(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  quality: number
): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imgData, 0, 0);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => {
        if (b) resolve(b);
        else reject(new Error('Không thể nén ảnh JPEG'));
      },
      'image/jpeg',
      quality
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function reencodeImageStream(
  pdfDoc: PDFDocument,
  originalStream: PDFRawStream,
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  jpegQuality: number
): Promise<PDFRawStream> {
  const origDict = originalStream.dict;
  const filters = getStreamFilterNames(origDict);
  const csInfo = getColorSpaceInfo(pdfDoc, origDict);

  // Build updated dictionary preserving structural metadata (ColorSpace, Intent, SMask, etc.)
  const newDict = origDict.clone(pdfDoc.context);
  newDict.set(PDFName.of('Width'), PDFNumber.of(width));
  newDict.set(PDFName.of('Height'), PDFNumber.of(height));
  newDict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
  newDict.delete(PDFName.of('DecodeParms'));
  newDict.delete(PDFName.of('Decode'));
  newDict.delete(PDFName.of('Length'));

  const totalPx = width * height;

  // Grayscale (or 1-channel ICCBased) -> lossless 8-bit FlateDecode so 1-channel ColorSpace matches 100%
  if (csInfo.kind === 'gray') {
    const gray = new Uint8Array(totalPx);
    for (let p = 0; p < totalPx; p++) {
      gray[p] = Math.round(0.299 * rgba[p * 4] + 0.587 * rgba[p * 4 + 1] + 0.114 * rgba[p * 4 + 2]);
    }
    const deflated = deflate(gray);
    newDict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
    return PDFRawStream.of(newDict, deflated);
  }

  // If original ColorSpace was Indexed/CMYK/Lab/other, normalize ColorSpace to DeviceRGB
  if (csInfo.kind === 'other') {
    newDict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
  }

  const preferJpeg = filters.includes('/DCTDecode') || filters.includes('/JPXDecode');
  if (preferJpeg) {
    const jpegBytes = await encodeRgbaToJpeg(rgba, width, height, jpegQuality);
    newDict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    return PDFRawStream.of(newDict, jpegBytes);
  }

  // Lossless 3-channel RGB FlateDecode
  const rgb = new Uint8Array(totalPx * 3);
  for (let p = 0; p < totalPx; p++) {
    rgb[p * 3] = rgba[p * 4];
    rgb[p * 3 + 1] = rgba[p * 4 + 1];
    rgb[p * 3 + 2] = rgba[p * 4 + 2];
  }
  const deflated = deflate(rgb);
  newDict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
  return PDFRawStream.of(newDict, deflated);
}

function preservePdfHeaderVersion(savedBytes: Uint8Array, originalVersion: string): Uint8Array {
  if (!originalVersion.match(/^1\.[0-7]$/)) return savedBytes;
  const targetHeader = `%PDF-${originalVersion}`;
  const currentHeader = new TextDecoder('latin1').decode(savedBytes.slice(0, 8));
  if (currentHeader.startsWith('%PDF-1.') && currentHeader !== targetHeader) {
    const out = new Uint8Array(savedBytes);
    for (let i = 0; i < 8; i++) {
      out[i] = targetHeader.charCodeAt(i);
    }
    return out;
  }
  return savedBytes;
}

export interface ProcessPdfResult {
  repairedBytes: Uint8Array;
  reports: PageRepairReport[];
  repairedStructure: PdfStructureInfo;
}

/**
 * Process the uploaded PDF file in-place:
 * - Preserves XMP Metadata (PDF/A), OutputIntents, StructTreeRoot, MarkInfo, Outlines
 * - Preserves every page's /Contents (OCR text layer), /Font, /MediaBox, /CropBox, /Rotate
 * - Repairs only the image XObjects on included pages
 */
export async function processPdfFile(
  originalBytes: Uint8Array,
  fileName: string,
  options: RepairOptions,
  manualEdits: ManualRegionEdit[],
  includedPages: Record<number, boolean>,
  onProgress?: (progress: ProcessingProgress) => void,
  jpegQuality = 0.93
): Promise<ProcessPdfResult> {
  const originalVersion = extractPdfVersion(originalBytes);
  const pdfDoc = await PDFDocument.load(originalBytes, {
    updateMetadata: false,
    ignoreEncryption: true,
  });

  const loadingTask = openWithPdfJs(originalBytes);
  const jsPdf = await loadingTask.promise;
  const libPages = pdfDoc.getPages();
  const totalPages = libPages.length;
  const reports: PageRepairReport[] = [];

  try {
    for (let i = 0; i < totalPages; i++) {
      const pageNumber = i + 1;
      const included = includedPages[pageNumber] !== false;

      onProgress?.({
        currentPage: pageNumber,
        totalPages,
        stage: 'repairing',
        message: `Đang xử lý trang ${pageNumber}/${totalPages}...`,
      });

      const libPage = libPages[i];
      const jsPage = await jsPdf.getPage(pageNumber);
      const rotation = jsPage.rotate || 0;
      const pageEdits = manualEdits.filter((e) => e.pageNumber === pageNumber);

      if (!included) {
        reports.push({
          pageNumber,
          included: false,
          imageXObjectsProcessed: 0,
          leftBordersRemoved: 0,
          rightBordersRemoved: 0,
          edgeStreaksRemoved: 0,
        outerSpecksRemoved: 0,
          tableBoxesProtected: 0,
          stampRegionsDetected: 0,
          purpleLinesRemoved: 0,
          whiteStampStreaksFixed: 0,
          darkStampStreaksFixed: 0,
          documentInkSpecksRemoved: 0,
          manualEditsApplied: 0,
          modified: false,
          imageResolution: 'Bỏ qua',
        });
        continue;
      }

      const xObjs: XObjectEntry[] = [];
      collectPageImageXObjects(pdfDoc, libPage.node.Resources(), new Set(), xObjs);

      let totalStats: ImageRepairStats = {
        leftBordersRemoved: 0,
        rightBordersRemoved: 0,
        edgeStreaksRemoved: 0,
        outerSpecksRemoved: 0,
        tableBoxesProtected: 0,
        stampRegionsDetected: 0,
        purpleLinesRemoved: 0,
        whiteStampStreaksFixed: 0,
        darkStampStreaksFixed: 0,
        documentInkSpecksRemoved: 0,
        manualEditsApplied: 0,
        modified: false,
      };
      let processedCount = 0;
      let resolutionText = 'Không có ảnh';

      for (const entry of xObjs) {
        const decoded = await decodeImageXObject(pdfDoc, entry.stream, entry.name, jsPage);
        if (!decoded) continue;

        processedCount++;
        resolutionText = `${decoded.width}×${decoded.height}`;

        const { repairedData, stats } = await repairInWorker(
          decoded.rgba,
          decoded.width,
          decoded.height,
          rotation,
          options,
          pageEdits
        );

        totalStats.leftBordersRemoved += stats.leftBordersRemoved;
        totalStats.rightBordersRemoved += stats.rightBordersRemoved;
        totalStats.edgeStreaksRemoved += stats.edgeStreaksRemoved;
        totalStats.outerSpecksRemoved += stats.outerSpecksRemoved;
        totalStats.tableBoxesProtected = Math.max(
          totalStats.tableBoxesProtected,
          stats.tableBoxesProtected
        );
        totalStats.stampRegionsDetected += stats.stampRegionsDetected;
        totalStats.purpleLinesRemoved += stats.purpleLinesRemoved;
        totalStats.whiteStampStreaksFixed += stats.whiteStampStreaksFixed;
        totalStats.darkStampStreaksFixed += stats.darkStampStreaksFixed;
        totalStats.documentInkSpecksRemoved += stats.documentInkSpecksRemoved;
        totalStats.manualEditsApplied += stats.manualEditsApplied;

        if (stats.modified) {
          totalStats.modified = true;
          const newStream = await reencodeImageStream(
            pdfDoc,
            entry.stream,
            repairedData,
            decoded.width,
            decoded.height,
            jpegQuality
          );
          pdfDoc.context.assign(entry.ref, newStream);
        }
      }

      reports.push({
        pageNumber,
        included: true,
        imageXObjectsProcessed: processedCount,
        leftBordersRemoved: totalStats.leftBordersRemoved,
        rightBordersRemoved: totalStats.rightBordersRemoved,
        edgeStreaksRemoved: totalStats.edgeStreaksRemoved,
        outerSpecksRemoved: totalStats.outerSpecksRemoved,
        tableBoxesProtected: totalStats.tableBoxesProtected,
        stampRegionsDetected: totalStats.stampRegionsDetected,
        purpleLinesRemoved: totalStats.purpleLinesRemoved,
        whiteStampStreaksFixed: totalStats.whiteStampStreaksFixed,
        darkStampStreaksFixed: totalStats.darkStampStreaksFixed,
        documentInkSpecksRemoved: totalStats.documentInkSpecksRemoved,
        manualEditsApplied: totalStats.manualEditsApplied,
        modified: totalStats.modified,
        imageResolution: resolutionText,
      });
    }
  } finally {
    await loadingTask.destroy();
  }

  onProgress?.({
    currentPage: totalPages,
    totalPages,
    stage: 'saving',
    message: 'Đang đóng gói PDF và bảo toàn lớp OCR, PDF/A...',
  });

  // useObjectStreams: false maintains PDF/A-1b compatibility and preserves /PDF-1.4 headers
  const rawSaved = await pdfDoc.save({
    useObjectStreams: false,
    addDefaultPage: false,
  });

  const repairedBytes = preservePdfHeaderVersion(rawSaved, originalVersion);

  onProgress?.({
    currentPage: totalPages,
    totalPages,
    stage: 'verifying',
    message: 'Đang kiểm tra lại cấu trúc OCR & PDF/A sau khi sửa...',
  });

  const repairedStructure = await inspectPdfStructure(repairedBytes, fileName);

  return {
    repairedBytes,
    reports,
    repairedStructure,
  };
}

/**
 * Render a crisp preview of a single PDF page to ImageData for interactive Split-Slider inspection.
 */
export async function renderOriginalPagePreview(
  bytes: Uint8Array,
  pageNumber: number,
  maxPreviewWidth = 1400
): Promise<{
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}> {
  const loadingTask = openWithPdfJs(bytes);
  const jsPdf = await loadingTask.promise;
  try {
    const page = await jsPdf.getPage(pageNumber);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, Math.max(1.0, maxPreviewWidth / baseVp.width));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d')!;
    await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return {
      width: canvas.width,
      height: canvas.height,
      rgba: imgData.data,
    };
  } finally {
    await loadingTask.destroy();
  }
}

/**
 * Generates a real 2-page PDF/A-1b-structured document with an invisible OCR text layer
 * from the 2 user-provided sample defect images so users can test the full workflow immediately.
 */
export async function createSamplePdfFromImages(): Promise<{ bytes: Uint8Array; fileName: string }> {
  const doc = await PDFDocument.create();

  // Add realistic PDF/A-1b XMP metadata & MarkInfo on Catalog
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>1</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  const xmpStream = doc.context.flateStream(xmp);
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmpStream));
  doc.catalog.set(PDFName.of('MarkInfo'), doc.context.obj({ Marked: true }));

  const samples = [
    {
      url: '/assets/aistudio/h_nh_1_df6e9041.jpg',
      format: 'jpg' as const,
      ocrText:
        'TRUONG THCS MAU DANH SACH NGUOI HOC DU LIEU MINH HOA TEN VA NGAY SINH KHONG CO THAT HIEU TRUONG NGUOI KY MAU',
    },
    {
      url: '/assets/aistudio/h_nh_2_c08a5e63.jpg',
      format: 'jpg' as const,
      ocrText:
        'Duyet cong nhan ket qua trang minh hoa Tong so 100 nguoi hoc TRUONG PHONG NGUOI KY MAU',
    },
    {
      url: '/assets/aistudio/image_2a368838.png',
      format: 'png' as const,
      ocrText:
        'Noi mau ngay 01 thang 01 nam 2000 NGUOI KY MAU ho ten chu ky va dong dau',
    },
  ];

  const {
    StandardFonts,
    PDFHexString,
    TextRenderingMode,
    pushGraphicsState,
    popGraphicsState,
    beginText,
    endText,
    setFontAndSize,
    setTextRenderingMode,
    setTextMatrix,
    showText,
  } = await import('pdf-lib');
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const sample of samples) {
    const resp = await fetch(sample.url);
    if (!resp.ok) {
      throw new Error(`Không tải được ảnh mẫu: ${sample.url}`);
    }
    const imgBytes = new Uint8Array(await resp.arrayBuffer());
    const embeddedImg =
      sample.format === 'png' ? await doc.embedPng(imgBytes) : await doc.embedJpg(imgBytes);
    const pageW = embeddedImg.width * 0.75;
    const pageH = embeddedImg.height * 0.75;
    const page = doc.addPage([pageW, pageH]);

    // Invisible OCR text layer (3 Tr = TextRenderingMode.Invisible)
    page.pushOperators(
      pushGraphicsState(),
      beginText(),
      setFontAndSize(font.name, 10),
      setTextRenderingMode(TextRenderingMode.Invisible),
      setTextMatrix(1, 0, 0, 1, 24, pageH - 40),
      showText(PDFHexString.fromText(sample.ocrText)),
      endText(),
      popGraphicsState()
    );

    // Draw scanned page raster image on top
    page.drawImage(embeddedImg, {
      x: 0,
      y: 0,
      width: pageW,
      height: pageH,
    });
  }

  const rawBytes = await doc.save({ useObjectStreams: false });
  const bytes = preservePdfHeaderVersion(rawBytes, '1.4');
  return { bytes, fileName: 'mau_ho_so_scan_OCR_PDFA.pdf' };
}
