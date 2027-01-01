import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  X,
  Zap,
  ZapOff,
  RefreshCw,
  Upload,
  Check,
  Loader2,
  Plus,
  Minus,
  Sparkles,
  Undo2,
  Search,
  Layers,
  ScanLine,
  AlertCircle
} from 'lucide-react';
import { ConditionType, FinishType, InventoryItem, MtgCard } from '../types';
import { DualPriceBadge, formatUsd } from './PriceBadge';
import { RarityBadge } from './RarityBadge';
import { GameChangerBadge } from './GameChangerBadge';
import { PrintingPickerModal } from './PrintingPickerModal';
import { CardZoomModal, ZoomableCard } from './CardZoomModal';

interface CardScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  locations: string[];
  defaultLocation?: string;
  onCardAddedToInventory: (nextItems?: InventoryItem[]) => Promise<void> | void;
}

interface ScannedSessionEntry {
  key: string;
  inventoryId?: number;
  card: MtgCard;
  quantity: number;
  finish: FinishType;
  condition: ConditionType;
  location: string;
  unitTcg: number;
}

interface StagedScanCard {
  key: string;
  card: MtgCard;
  quantity: number;
  finish: FinishType;
  condition: ConditionType;
  location: string;
  unitTcg: number;
  confidence: number;
  candidates: MtgCard[];
}

interface OcrMatchResponse {
  bestMatch: MtgCard | null;
  candidates: MtgCard[];
  cleanedTitle: string;
  detectedSetCode: string;
  detectedCollectorNumber: string;
  confidence: number;
  matchSource: string;
  rejected?: boolean;
  error?: string | null;
  visionEnabled?: boolean;
}

const KEYBOARD_NOISE_TOKENS = new Set([
  'esc', 'escape', 'tab', 'caps', 'capslock', 'shift', 'ctrl', 'control',
  'alt', 'fn', 'win', 'cmd', 'command', 'option', 'enter', 'return', 'backspace',
  'space', 'spacebar', 'del', 'delete', 'ins', 'insert', 'home', 'end', 'pgup', 'pgdn',
  'prtsc', 'scrlk', 'pause', 'break', 'num', 'numlock', 'menu', 'scroll', 'lock',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
  'qwerty', 'qwert', 'asdf', 'asdfg', 'zxcv', 'logitech', 'corsair', 'razer',
  'steelseries', 'hyperx', 'keychron', 'glorious', 'asus', 'rog', 'dell', 'lenovo',
  'nvidia', 'intel', 'gaming', 'rgb', 'usb', 'hdmi', 'wifi'
]);

/**
 * Fast pre-OCR visual sanity check on the aligned 63:88 card box.
 * Immediately rejects blank/uniform desk mats, covered lenses, blown-out glare,
 * and surfaces with no readable title-band contrast before OCR runs.
 */
function analyzeFrameForCardPresence(
  source: HTMLVideoElement | HTMLImageElement,
  cardBox: { x: number; y: number; w: number; h: number }
): { ok: boolean; reason?: string } {
  const w = 126;
  const h = 176;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { ok: true };

  ctx.drawImage(source, cardBox.x, cardBox.y, cardBox.w, cardBox.h, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const total = w * h;
  const lum = new Uint8Array(total);
  const hist = new Uint32Array(256);

  let sum = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    lum[p] = g;
    hist[g]++;
    sum += g;
  }
  const mean = sum / total;

  let varSum = 0;
  for (let p = 0; p < total; p++) {
    const d = lum[p] - mean;
    varSum += d * d;
  }
  const stdDev = Math.sqrt(varSum / total);

  let p05 = 0;
  let p95 = 255;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= total * 0.05 && p05 === 0) p05 = v;
    if (acc >= total * 0.95) {
      p95 = v;
      break;
    }
  }
  const dynamicRange = p95 - p05;

  if (mean < 14) {
    return { ok: false, reason: 'Frame is too dark — no Magic card detected. Improve lighting or hold a card inside the frame.' };
  }
  if (mean > 246) {
    return { ok: false, reason: 'Too much glare — no Magic card detected. Tilt the card slightly away from light.' };
  }
  if (stdDev < 16 || dynamicRange < 46) {
    return { ok: false, reason: 'Not a Magic card — surface looks blank or flat (desk/mat). Place a card inside the frame.' };
  }

  // Check the top title band (y: 2%..22%, x: 4%..88%) for actual letter-stroke contrast transitions
  const x0 = Math.floor(w * 0.04);
  const x1 = Math.floor(w * 0.88);
  const y0 = Math.floor(h * 0.02);
  const y1 = Math.floor(h * 0.22);

  let tCount = 0;
  let tSum = 0;
  let tMin = 255;
  let tMax = 0;
  let strongEdges = 0;
  for (let y = y0; y < y1; y++) {
    const rowOff = y * w;
    for (let x = x0; x < x1; x++) {
      const v = lum[rowOff + x];
      tCount++;
      tSum += v;
      if (v < tMin) tMin = v;
      if (v > tMax) tMax = v;
      if (x > x0 && Math.abs(v - lum[rowOff + x - 1]) >= 18) {
        strongEdges++;
      }
    }
  }
  const tMean = tSum / Math.max(1, tCount);
  let tVarSum = 0;
  for (let y = y0; y < y1; y++) {
    const rowOff = y * w;
    for (let x = x0; x < x1; x++) {
      const d = lum[rowOff + x] - tMean;
      tVarSum += d * d;
    }
  }
  const tStdDev = Math.sqrt(tVarSum / Math.max(1, tCount));
  const tRange = tMax - tMin;
  const edgeRatio = strongEdges / Math.max(1, tCount);

  if (tStdDev < 10 || tRange < 30 || edgeRatio < 0.012) {
    return {
      ok: false,
      reason: 'No card title detected — align a Magic card so its name sits inside the amber Card Name zone.'
    };
  }

  return { ok: true };
}

function isLikelyKeyboardOrNoiseLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (!trimmed) return true;
  const nonSpace = trimmed.replace(/\s+/g, '');
  if (nonSpace.length < 3) return true;
  const cleanChars = (trimmed.match(/[A-Za-z0-9',\-\s]/g) || []).length;
  const cleanRatio = cleanChars / Math.max(1, trimmed.length);
  if (cleanRatio < 0.68) return true;

  const alphaCount = (trimmed.match(/[A-Za-z]/g) || []).length;
  if (alphaCount < 3) return true;

  const low = trimmed.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!low || KEYBOARD_NOISE_TOKENS.has(low)) return true;

  // Reject keyboard key rows like "Q W E R T Y" or "F1 F2 F3 F4"
  const tokens = low.split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const keyLike = tokens.filter(
      t => t.length <= 2 || /^f\d{1,2}$/.test(t) || /^\d+$/.test(t) || KEYBOARD_NOISE_TOKENS.has(t)
    );
    if (keyLike.length / tokens.length >= 0.65) return true;
  }

  return false;
}

function extractScoredOcrLines(
  ocrData: any,
  minLineConf: number
): { lines: string[]; bestConfidence: number } {
  const results: Array<{ text: string; conf: number }> = [];
  const overallConf = typeof ocrData?.confidence === 'number' ? ocrData.confidence : 0;

  // Prefer structured Tesseract.js v7 blocks -> paragraphs -> lines for accurate per-line confidence
  if (Array.isArray(ocrData?.blocks) && ocrData.blocks.length > 0) {
    for (const block of ocrData.blocks) {
      const paragraphs = Array.isArray(block?.paragraphs) ? block.paragraphs : [];
      for (const para of paragraphs) {
        const lines = Array.isArray(para?.lines) ? para.lines : [];
        for (const line of lines) {
          const text = String(line?.text || '').trim();
          const conf = typeof line?.confidence === 'number' ? line.confidence : overallConf;
          if (!text || conf < minLineConf) continue;
          if (isLikelyKeyboardOrNoiseLine(text)) continue;
          results.push({ text, conf });
        }
      }
    }
  }

  // Fallback to raw text split if blocks were not populated
  if (results.length === 0 && ocrData?.text && overallConf >= minLineConf) {
    for (const line of extractCleanLines(ocrData.text)) {
      if (!isLikelyKeyboardOrNoiseLine(line)) {
        results.push({ text: line, conf: overallConf });
      }
    }
  }

  const deduped: string[] = [];
  let bestConfidence = 0;
  for (const r of results) {
    if (r.conf > bestConfidence) bestConfidence = Math.round(r.conf);
    if (!deduped.includes(r.text)) deduped.push(r.text);
  }
  return { lines: deduped, bestConfidence };
}

/**
 * Preprocess a cropped card canvas region for crisp OCR:
 * - Convert to luminance grayscale
 * - Optional polarity mode: 'normal' (keep dark text on light), 'invert' (white text on dark), 'auto' (invert if dark)
 * - Percentile contrast stretch (4th-96th) so glare/shadows don't wash out letters
 */
function preprocessCanvasForOcr(
  source: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetWidth: number,
  invertMode: 'normal' | 'invert' | 'auto' = 'normal'
): { canvas: HTMLCanvasElement; avgLum: number } {
  const safeSw = Math.max(4, Math.round(sw));
  const safeSh = Math.max(4, Math.round(sh));
  const scale = Math.max(1, targetWidth / safeSw);
  const outW = Math.round(safeSw * scale);
  const outH = Math.round(safeSh * scale);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { canvas, avgLum: 128 };

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, safeSw, safeSh, 0, 0, outW, outH);

  const imgData = ctx.getImageData(0, 0, outW, outH);
  const data = imgData.data;
  const pixelCount = outW * outH;
  const lum = new Uint8Array(pixelCount);
  const hist = new Uint32Array(256);

  let lumSum = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    lum[p] = g;
    hist[g]++;
    lumSum += g;
  }

  const avgLum = lumSum / Math.max(1, pixelCount);
  const shouldInvert = invertMode === 'invert' || (invertMode === 'auto' && avgLum < 115);

  // Compute 4th and 96th percentile bounds for robust contrast stretching
  let lowBound = 0;
  let highBound = 255;
  let acc = 0;
  const lowTarget = pixelCount * 0.04;
  const highTarget = pixelCount * 0.96;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= lowTarget && lowBound === 0) lowBound = v;
    if (acc >= highTarget) {
      highBound = v;
      break;
    }
  }
  const range = Math.max(18, highBound - lowBound);

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    let v = ((lum[p] - lowBound) * 255) / range;
    if (v < 0) v = 0;
    else if (v > 255) v = 255;
    if (shouldInvert) v = 255 - v;
    // Gentle S-curve contrast boost to sharpen letters
    v = v < 128 ? v * 0.85 : Math.min(255, 128 + (v - 128) * 1.18);
    const rounded = Math.round(v);
    data[i] = rounded;
    data[i + 1] = rounded;
    data[i + 2] = rounded;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return { canvas, avgLum };
}

function extractCleanLines(text: string): string[] {
  return String(text || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.replace(/[^A-Za-z0-9]/g, '').length >= 2);
}

/**
 * Compute the exact native source rectangle of the visible alignment card frame on an `object-cover` video element.
 */
function computeCardFrameInVideo(video: HTMLVideoElement, frameEl: HTMLElement | null) {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;

  if (!frameEl) {
    // Fallback: centered 63:88 card occupying ~72% of video height
    const cardH = vh * 0.72;
    const cardW = cardH * (63 / 88);
    return {
      x: Math.max(0, (vw - cardW) / 2),
      y: Math.max(0, (vh - cardH) / 2),
      w: Math.min(vw, cardW),
      h: Math.min(vh, cardH)
    };
  }

  const videoRect = video.getBoundingClientRect();
  const frameRect = frameEl.getBoundingClientRect();
  if (videoRect.width <= 0 || videoRect.height <= 0) {
    const cardH = vh * 0.72;
    const cardW = cardH * (63 / 88);
    return { x: (vw - cardW) / 2, y: (vh - cardH) / 2, w: cardW, h: cardH };
  }

  // `object-cover` scales the video uniformly so it fills the container, cropping the excess dimension
  const scale = Math.max(videoRect.width / vw, videoRect.height / vh);
  const renderedW = vw * scale;
  const renderedH = vh * scale;
  const offsetX = (renderedW - videoRect.width) / 2;
  const offsetY = (renderedH - videoRect.height) / 2;

  const relX = frameRect.left - videoRect.left;
  const relY = frameRect.top - videoRect.top;

  const sx = Math.max(0, (relX + offsetX) / scale);
  const sy = Math.max(0, (relY + offsetY) / scale);
  const sw = Math.min(vw - sx, frameRect.width / scale);
  const sh = Math.min(vh - sy, frameRect.height / scale);

  return { x: sx, y: sy, w: sw, h: sh };
}

function getCardUnitTcgPrice(card: MtgCard, finish: FinishType): number {
  if (finish === 'etched') {
    return Number(card.tcg_usd_etched ?? card.tcg_usd_foil ?? card.tcg_usd ?? 0);
  }
  if (finish === 'foil') {
    return Number(card.tcg_usd_foil ?? card.tcg_usd ?? 0);
  }
  return Number(card.tcg_usd ?? card.tcg_usd_foil ?? 0);
}

export const CardScannerModal: React.FC<CardScannerModalProps> = ({
  isOpen,
  onClose,
  locations,
  defaultLocation = 'Main Binder',
  onCardAddedToInventory
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardFrameRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ocrWorkerRef = useRef<any>(null);
  const ocrLoadingPromiseRef = useRef<Promise<any> | null>(null);
  const prevSamplePixelsRef = useRef<Uint8ClampedArray | null>(null);
  const steadyTicksRef = useRef<number>(0);
  const motionSinceLastScanRef = useRef<boolean>(true);
  const lastAutoScanAtRef = useRef<number>(0);
  const lastAutoScannedCardIdRef = useRef<string | null>(null);
  const scanningRef = useRef<boolean>(false);
  const stagingSliderRef = useRef<HTMLDivElement | null>(null);

  // Camera state
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [autoScanEnabled, setAutoScanEnabled] = useState(true);
  const [autoAddEnabled, setAutoAddEnabled] = useState(false);
  const [sensitivity, setSensitivity] = useState<'high' | 'normal' | 'strict'>('strict');
  const [autoScanHint, setAutoScanHint] = useState<string>('');

  // OCR & scanning state
  const [ocrStatus, setOcrStatus] = useState<'idle' | 'loading_engine' | 'ready' | 'error'>('idle');
  const [ocrErrorMsg, setOcrErrorMsg] = useState<string | null>(null);
  const [ocrProgressPct, setOcrProgressPct] = useState<number>(0);
  const [scanning, setScanning] = useState(false);
  const [scanPulse, setScanPulse] = useState(false);
  const [scanErrorPulse, setScanErrorPulse] = useState(false);
  const [scanErrorToast, setScanErrorToast] = useState<string | null>(null);
  const [lastPreviewThumb, setLastPreviewThumb] = useState<string | null>(null);
  const [lastTitleCropPreview, setLastTitleCropPreview] = useState<string | null>(null);
  const [ocrRawText, setOcrRawText] = useState('');
  const [editableQuery, setEditableQuery] = useState('');
  const [detectedSetInfo, setDetectedSetInfo] = useState<{ setCode: string; collectorNumber: string }>({
    setCode: '',
    collectorNumber: ''
  });
  const [matchConfidence, setMatchConfidence] = useState<number>(0);
  const [matchSource, setMatchSource] = useState<string>('');
  const [matchedCard, setMatchedCard] = useState<MtgCard | null>(null);
  const [candidates, setCandidates] = useState<MtgCard[]>([]);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const [manualSearching, setManualSearching] = useState(false);

  // Sticky session collection settings
  const [location, setLocation] = useState<string>(defaultLocation || 'Main Binder');
  const [finish, setFinish] = useState<FinishType>('nonfoil');
  const [condition, setCondition] = useState<ConditionType>('NM');
  const [quantity, setQuantity] = useState<number>(1);
  const [addingCard, setAddingCard] = useState<boolean>(false);
  const [justAddedToast, setJustAddedToast] = useState<string | null>(null);
  const [showPrintingPicker, setShowPrintingPicker] = useState<boolean>(false);
  const [zoomedScannedCard, setZoomedScannedCard] = useState<ZoomableCard | null>(null);
  const [zoomedCardsList, setZoomedCardsList] = useState<ZoomableCard[]>([]);
  const [showMobileInspector, setShowMobileInspector] = useState<boolean>(false);

  // Session scan log (already saved to Collection) & Temporary Verification Queue (when Auto-Add is OFF)
  const [sessionHistory, setSessionHistory] = useState<ScannedSessionEntry[]>([]);
  const [stagedCards, setStagedCards] = useState<StagedScanCard[]>([]);
  const [activeStagedKey, setActiveStagedKey] = useState<string | null>(null);
  const [addingAllStaged, setAddingAllStaged] = useState<boolean>(false);

  const allLocations = useMemo(
    () =>
      Array.from(
        new Set([
          'Main Binder',
          'Staples Binder',
          'Trade Binder',
          'Commander Box',
          'Lands Binder',
          ...locations.filter(Boolean)
        ])
      ),
    [locations]
  );

  useEffect(() => {
    if (defaultLocation && defaultLocation !== 'ALL') {
      setLocation(defaultLocation);
    }
  }, [defaultLocation]);

  // Escape key closes modal (unless zoom or printing picker is open)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !showPrintingPicker && !zoomedScannedCard) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, showPrintingPicker, zoomedScannedCard, onClose]);

  // Lazy-initialize a single warm Tesseract.js English OCR worker served from same-origin /api/ocr-assets/
  const ensureOcrWorker = useCallback(async () => {
    if (ocrWorkerRef.current) return ocrWorkerRef.current;
    if (ocrLoadingPromiseRef.current) return ocrLoadingPromiseRef.current;

    setOcrStatus('loading_engine');
    setOcrErrorMsg(null);
    const promise = (async () => {
      try {
        const Tesseract = await import('tesseract.js');
        const origin = typeof window !== 'undefined' ? window.location.origin : '';
        const worker = await Tesseract.createWorker('eng', 1, {
          workerPath: `${origin}/api/ocr-assets/worker.min.js`,
          corePath: `${origin}/api/ocr-assets/core`,
          workerBlobURL: false,
          logger: (m: any) => {
            if (m && typeof m.progress === 'number') {
              setOcrProgressPct(Math.round(m.progress * 100));
            }
          }
        });
        ocrWorkerRef.current = worker;
        setOcrStatus('ready');
        setOcrProgressPct(100);
        return worker;
      } catch (err: any) {
        console.error('Failed to initialize OCR engine:', err);
        setOcrStatus('error');
        setOcrErrorMsg(err?.message || 'OCR engine could not initialize.');
        throw err;
      } finally {
        ocrLoadingPromiseRef.current = null;
      }
    })();

    ocrLoadingPromiseRef.current = promise;
    return promise;
  }, []);

  // Pre-warm OCR worker as soon as modal opens
  useEffect(() => {
    if (!isOpen) return;
    void ensureOcrWorker().catch(() => {});
  }, [isOpen, ensureOcrWorker]);

  // Clean up OCR worker when modal unmounts
  useEffect(() => {
    return () => {
      if (ocrWorkerRef.current) {
        void ocrWorkerRef.current.terminate().catch(() => {});
        ocrWorkerRef.current = null;
      }
    };
  }, []);

  // Start / stop live phone rear camera
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Live camera stream requires HTTPS (aether-vault.com / localhost). You can still tap "Take Photo / Upload" below to scan with your phone camera!'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        try {
          const caps = (track.getCapabilities ? track.getCapabilities() : {}) as any;
          setTorchSupported(Boolean(caps && caps.torch));
        } catch {
          setTorchSupported(false);
        }
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        setCameraReady(true);
      }
    } catch (err: any) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission was denied. Allow camera access in your browser settings, or tap "Take Photo / Upload" below.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError(
          'No camera detected on this device. Tap "Take Photo / Upload" below to scan a card photo.'
        );
      } else {
        setCameraError(
          `Could not start live camera (${err?.message || 'unavailable'}). Tap "Take Photo / Upload" below to use your phone camera.`
        );
      }
    }
  }, [facingMode, stopCamera]);

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      return;
    }
    void startCamera();
    return () => {
      stopCamera();
    };
  }, [isOpen, startCamera, stopCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] as any });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  // Add matched card into Vault inventory
  const addCardToVault = useCallback(
    async (cardToAdd: MtgCard, qtyOverride?: number) => {
      if (!cardToAdd || addingCard) return;
      const finalQty = Math.max(1, qtyOverride ?? quantity);
      setAddingCard(true);
      try {
        const res = await fetch('/api/inventory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            card: cardToAdd,
            quantity: finalQty,
            finish,
            condition,
            location
          })
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = await res.json();
        const nextItems: InventoryItem[] = json.items || [];
        const insertedItem = nextItems.find(
          i => i.scryfall_id === cardToAdd.scryfall_id && i.location === location && i.finish === finish
        ) || nextItems[0];

        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(35);
        }

        const unitTcg = getCardUnitTcgPrice(cardToAdd, finish);
        setSessionHistory(prev => [
          {
            key: `${cardToAdd.scryfall_id}-${Date.now()}`,
            inventoryId: insertedItem?.id,
            card: cardToAdd,
            quantity: finalQty,
            finish,
            condition,
            location,
            unitTcg
          },
          ...prev
        ]);

        setJustAddedToast(`✓ Added ${finalQty}x ${cardToAdd.name} (${cardToAdd.set_code.toUpperCase()}) to ${location}`);
        setTimeout(() => {
          setJustAddedToast(prev => (prev && prev.includes(cardToAdd.name) ? null : prev));
        }, 2600);

        setQuantity(1);
        motionSinceLastScanRef.current = false;
        await onCardAddedToInventory(nextItems);
      } catch (err: any) {
        setScanMessage(`Could not add card: ${err?.message || 'network error'}`);
      } finally {
        setAddingCard(false);
      }
    },
    [addingCard, quantity, finish, condition, location, onCardAddedToInventory]
  );

  // Undo the most recently scanned entry in this session
  const handleUndoLastScan = async () => {
    const last = sessionHistory[0];
    if (!last || !last.inventoryId) return;
    try {
      const res = await fetch(`/api/inventory/${last.inventoryId}`, { method: 'DELETE' });
      if (res.ok) {
        const json = await res.json();
        setSessionHistory(prev => prev.slice(1));
        setJustAddedToast(`Undid ${last.card.name}`);
        await onCardAddedToInventory(json.items || []);
      }
    } catch {
      // ignore
    }
  };

  const showScanBanner = useCallback((msg: string) => {
    setScanErrorToast(null);
    setJustAddedToast(msg);
    setTimeout(() => {
      setJustAddedToast(prev => (prev === msg ? null : prev));
    }, 2800);
  }, []);

  const showScanErrorBanner = useCallback((msg: string) => {
    setJustAddedToast(null);
    setScanErrorToast(msg);
    setScanErrorPulse(true);
    setTimeout(() => setScanErrorPulse(false), 550);
    setTimeout(() => {
      setScanErrorToast(prev => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  // Push a scanned card into the temporary verification sliding bar (when Auto-Add is OFF)
  const stageScannedCard = useCallback(
    (cardToStage: MtgCard, cardCandidates: MtgCard[], confidence: number) => {
      const unitTcg = getCardUnitTcgPrice(cardToStage, finish);
      const newKey = `staged-${cardToStage.scryfall_id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const entry: StagedScanCard = {
        key: newKey,
        card: cardToStage,
        quantity: 1,
        finish,
        condition,
        location,
        unitTcg,
        confidence,
        candidates: cardCandidates
      };
      setStagedCards(prev => [entry, ...prev]);
      setActiveStagedKey(newKey);
      requestAnimationFrame(() => {
        stagingSliderRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
      });
      showScanBanner(
        `✓ Scanned: ${cardToStage.name} (${cardToStage.set_code.toUpperCase()}) • ${formatUsd(unitTcg)}`
      );
    },
    [finish, condition, location, showScanBanner]
  );

  // Batch-add ALL temporarily stored verified cards into Collection Vault
  const handleAddAllStagedCards = useCallback(async () => {
    if (stagedCards.length === 0 || addingAllStaged) return;
    setAddingAllStaged(true);
    setScanMessage(null);
    try {
      const payloadEntries = stagedCards.map(s => ({
        card: s.card,
        quantity: s.quantity,
        finish: s.finish,
        condition: s.condition,
        location: s.location
      }));

      let res = await fetch('/api/inventory/bulk-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: payloadEntries })
      });

      let nextItems: InventoryItem[] = [];
      let totalAdded = stagedCards.reduce((sum, s) => sum + s.quantity, 0);

      if (res.status === 404) {
        // Fallback if older server instance doesn't have /api/inventory/bulk-add yet
        for (const entry of payloadEntries) {
          const singleRes = await fetch('/api/inventory', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(entry)
          });
          if (singleRes.ok) {
            const j = await singleRes.json();
            nextItems = j.items || nextItems;
          }
        }
      } else {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        nextItems = json.items || [];
        totalAdded = Number(json.addedCount || totalAdded);
      }

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([30, 40, 30]);
      }

      const addedHistoryEntries: ScannedSessionEntry[] = stagedCards.map(s => {
        const matchedInv = nextItems.find(
          i => i.scryfall_id === s.card.scryfall_id && i.location === s.location && i.finish === s.finish
        );
        return {
          key: `${s.key}-saved`,
          inventoryId: matchedInv?.id,
          card: s.card,
          quantity: s.quantity,
          finish: s.finish,
          condition: s.condition,
          location: s.location,
          unitTcg: s.unitTcg
        };
      });

      setSessionHistory(prev => [...addedHistoryEntries, ...prev]);
      setStagedCards([]);
      setActiveStagedKey(null);
      setMatchedCard(null);
      setCandidates([]);
      lastAutoScannedCardIdRef.current = null;
      showScanBanner(`✓ Added ${totalAdded} card${totalAdded === 1 ? '' : 's'} to your Collection!`);
      await onCardAddedToInventory(nextItems);
    } catch (err: any) {
      setScanMessage(`Could not add scanned cards: ${err?.message || 'network error'}`);
    } finally {
      setAddingAllStaged(false);
    }
  }, [stagedCards, addingAllStaged, onCardAddedToInventory, showScanBanner]);

  const updateStagedEntry = useCallback((key: string, updater: (prev: StagedScanCard) => StagedScanCard | null) => {
    setStagedCards(prev => {
      const next: StagedScanCard[] = [];
      for (const item of prev) {
        if (item.key !== key) {
          next.push(item);
        } else {
          const updated = updater(item);
          if (updated) next.push(updated);
        }
      }
      return next;
    });
  }, []);

  // Run OCR + backend strict card validation on a cropped card region from either live video or an uploaded image
  const processCardRegion = useCallback(
    async (
      source: HTMLVideoElement | HTMLImageElement,
      cardBox: { x: number; y: number; w: number; h: number },
      isAutoTrigger = false
    ) => {
      if (scanningRef.current) return;
      scanningRef.current = true;
      setScanning(true);
      setScanPulse(true);
      setTimeout(() => setScanPulse(false), 320);
      setScanMessage(null);
      setScanErrorToast(null);

      try {
        // Save a quick thumbnail of the scanned frame for visual feedback
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 252;
        thumbCanvas.height = 352;
        const thumbCtx = thumbCanvas.getContext('2d');
        let cardJpegB64 = '';
        if (thumbCtx) {
          thumbCtx.drawImage(source, cardBox.x, cardBox.y, cardBox.w, cardBox.h, 0, 0, 252, 352);
          cardJpegB64 = thumbCanvas.toDataURL('image/jpeg', 0.82);
          setLastPreviewThumb(cardJpegB64);
        }

        // Step 1: Fast pre-OCR visual presence gate — rejects desk mats, blank tables, glare, and dark frames immediately
        const visualCheck = analyzeFrameForCardPresence(source, cardBox);
        if (!visualCheck.ok) {
          const reason = visualCheck.reason || 'Not a Magic card — place an MTG card inside the frame.';
          setMatchedCard(null);
          setCandidates([]);
          setMatchConfidence(0);
          setOcrRawText('');
          setScanMessage(reason);
          showScanErrorBanner(reason);
          return;
        }

        // Crop 1: Generous Title Bar (y: 2%..22%, x: 3%..88%)
        const titleCrop1 = preprocessCanvasForOcr(
          source,
          cardBox.x + cardBox.w * 0.03,
          cardBox.y + cardBox.h * 0.02,
          cardBox.w * 0.85,
          cardBox.h * 0.20,
          840,
          'normal'
        );
        setLastTitleCropPreview(titleCrop1.canvas.toDataURL('image/jpeg', 0.78));

        // Crop 2: Bottom-left Collector Info (set code + collector number, auto-inverts white-on-black border)
        const collectorCrop = preprocessCanvasForOcr(
          source,
          cardBox.x + cardBox.w * 0.01,
          cardBox.y + cardBox.h * 0.83,
          cardBox.w * 0.60,
          cardBox.h * 0.16,
          640,
          'auto'
        );

        const minOcrLineConf = sensitivity === 'strict' ? 52 : sensitivity === 'normal' ? 42 : 34;
        const collectedLines: string[] = [];
        let bestOcrConfidence = 0;
        let rawCollector = '';
        let ocrFailedMessage = '';

        const runMatchApi = async (lines: string[], collectorTxt: string, ocrConf: number) => {
          const res = await fetch('/api/scryfall/ocr-match', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              rawTitle: lines[0] || '',
              rawLines: lines,
              rawCollector: collectorTxt,
              imageBase64: cardJpegB64,
              sensitivity,
              ocrConfidence: ocrConf,
              isManualQuery: false
            })
          });
          if (!res.ok) throw new Error(`Match failed (HTTP ${res.status})`);
          return (await res.json()) as OcrMatchResponse;
        };

        let worker: any = null;
        try {
          worker = await ensureOcrWorker();
        } catch (ocrErr: any) {
          ocrFailedMessage = ocrErr?.message || 'OCR engine failed to load';
        }

        if (worker) {
          try {
            // Pass 1: Standard dark-on-light title band using PSM 6 (SINGLE_BLOCK) with structured line confidences
            await worker.setParameters({ tessedit_pageseg_mode: '6' as any });
            const titleRes = await worker.recognize(titleCrop1.canvas, {}, { blocks: true });
            const pass1 = extractScoredOcrLines(titleRes?.data, minOcrLineConf);
            if (pass1.bestConfidence > bestOcrConfidence) bestOcrConfidence = pass1.bestConfidence;
            for (const line of pass1.lines) {
              if (!collectedLines.includes(line)) collectedLines.push(line);
            }

            // Pass 1b: If the title band is dark (full-art / Secret Lair / black border) or yielded no clean lines, try inverted polarity
            if (collectedLines.length === 0 || titleCrop1.avgLum < 120) {
              const titleCropInv = preprocessCanvasForOcr(
                source,
                cardBox.x + cardBox.w * 0.03,
                cardBox.y + cardBox.h * 0.02,
                cardBox.w * 0.85,
                cardBox.h * 0.20,
                840,
                'invert'
              );
              const invRes = await worker.recognize(titleCropInv.canvas, {}, { blocks: true });
              const passInv = extractScoredOcrLines(invRes?.data, minOcrLineConf);
              if (passInv.bestConfidence > bestOcrConfidence) bestOcrConfidence = passInv.bestConfidence;
              for (const line of passInv.lines) {
                if (!collectedLines.includes(line)) collectedLines.push(line);
              }
            }

            // Only read bottom-left collector info if we actually read a valid card-like title
            if (collectedLines.length > 0) {
              await worker.setParameters({ tessedit_pageseg_mode: '11' as any });
              const colRes = await worker.recognize(collectorCrop.canvas);
              rawCollector = (colRes?.data?.text || '').trim();
            }
          } catch (ocrErr: any) {
            ocrFailedMessage = ocrErr?.message || 'OCR read error';
          }
        }

        // If local OCR found zero clean card-like title lines (e.g. desk mat, keyboard keys, non-card object), reject with a clear error!
        if (collectedLines.length === 0 && !ocrFailedMessage) {
          setMatchedCard(null);
          setCandidates([]);
          setMatchConfidence(0);
          setOcrRawText('');
          const errMsg = 'Not a Magic card — no valid card title detected inside the frame.';
          setScanMessage(errMsg);
          showScanErrorBanner(errMsg);
          return;
        }

        let data = await runMatchApi(collectedLines, rawCollector, bestOcrConfidence);

        // Pass 2 (Title-Zone Fallback only, never scanning half the frame): if Pass 1 was slightly misaligned, retry a slightly taller title crop (1%..27%)
        if (
          worker &&
          sensitivity !== 'strict' &&
          (!data.bestMatch || (data.confidence || 0) < 82)
        ) {
          try {
            const altTitleCrop = preprocessCanvasForOcr(
              source,
              cardBox.x + cardBox.w * 0.02,
              cardBox.y + cardBox.h * 0.01,
              cardBox.w * 0.90,
              cardBox.h * 0.26,
              880,
              'normal'
            );
            await worker.setParameters({ tessedit_pageseg_mode: '6' as any });
            const altRes = await worker.recognize(altTitleCrop.canvas, {}, { blocks: true });
            const passAlt = extractScoredOcrLines(altRes?.data, minOcrLineConf);
            if (passAlt.bestConfidence > bestOcrConfidence) bestOcrConfidence = passAlt.bestConfidence;
            let addedNew = false;
            for (const line of passAlt.lines) {
              if (!collectedLines.includes(line)) {
                collectedLines.push(line);
                addedNew = true;
              }
            }
            if (addedNew) {
              const retryData = await runMatchApi(collectedLines, rawCollector, bestOcrConfidence);
              if (retryData.bestMatch && (retryData.confidence || 0) >= (data.confidence || 0)) {
                data = retryData;
              }
            }
          } catch {
            // keep Pass 1 result
          }
        }

        const minAcceptConfidence = sensitivity === 'strict' ? 80 : sensitivity === 'normal' ? 74 : 68;
        const isAcceptedMatch = Boolean(
          data.bestMatch && !data.rejected && (data.confidence || 0) >= minAcceptConfidence
        );

        const rawTitleSummary = collectedLines.slice(0, 2).join(' | ');
        setOcrRawText(rawTitleSummary);

        if (!isAcceptedMatch) {
          // NEVER output a bogus card suggestion for non-card objects (keyboards, desk mats, etc.)
          setMatchedCard(null);
          setCandidates([]);
          setMatchConfidence(0);
          setMatchSource(data.matchSource || 'rejected_not_card');
          setDetectedSetInfo({ setCode: '', collectorNumber: '' });
          const errMsg = ocrFailedMessage
            ? `OCR issue: ${ocrFailedMessage}. Try refreshing or typing the card name manually.`
            : data.error || 'Not a Magic card — place an MTG card clearly inside the frame.';
          setScanMessage(errMsg);
          showScanErrorBanner(errMsg);
          return;
        }

        const best = data.bestMatch!;
        setEditableQuery(data.cleanedTitle || best.name);
        setDetectedSetInfo({
          setCode: data.detectedSetCode || '',
          collectorNumber: data.detectedCollectorNumber || ''
        });
        setMatchConfidence(data.confidence || 0);
        setMatchSource(data.matchSource || '');
        setCandidates(data.candidates || [best]);
        setMatchedCard(best);
        setQuantity(1);

        const isSameHeldCard =
          isAutoTrigger &&
          lastAutoScannedCardIdRef.current &&
          lastAutoScannedCardIdRef.current === best.scryfall_id;

        if (!isSameHeldCard) {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(30);
          }
          lastAutoScannedCardIdRef.current = best.scryfall_id;
          const autoAddThreshold = sensitivity === 'high' ? 82 : sensitivity === 'normal' ? 88 : 93;
          if (autoAddEnabled && (data.confidence || 0) >= autoAddThreshold) {
            await addCardToVault(best, 1);
          } else if (!autoAddEnabled) {
            // Stage automatically into the bottom sliding verification bar
            stageScannedCard(best, data.candidates || [best], data.confidence || 0);
          } else {
            // Auto-Add is ON, but confidence was below auto-add threshold — notify user to verify
            showScanBanner(
              `✓ Scanned: ${best.name} (${best.set_code.toUpperCase()}) — Tap Add to confirm`
            );
          }
        }
      } catch (err: any) {
        const msg = err?.message || 'Scan failed — please try again.';
        setScanMessage(msg);
        showScanErrorBanner(msg);
      } finally {
        scanningRef.current = false;
        setScanning(false);
        lastAutoScanAtRef.current = Date.now();
      }
    },
    [ensureOcrWorker, autoAddEnabled, sensitivity, addCardToVault, stageScannedCard, showScanBanner, showScanErrorBanner]
  );

  // Trigger scan from the live video viewfinder
  const handleScanLiveFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.readyState < 2) return;
    lastAutoScannedCardIdRef.current = null;
    const box = computeCardFrameInVideo(video, cardFrameRef.current);
    void processCardRegion(video, box, false);
  }, [cameraReady, processCardRegion]);

  // Hands-free Auto-Scan loop with configurable handheld sensitivity (High / Normal / Strict)
  useEffect(() => {
    if (!isOpen || !cameraReady || !autoScanEnabled || Boolean(zoomedScannedCard) || showPrintingPicker) {
      prevSamplePixelsRef.current = null;
      steadyTicksRef.current = 0;
      setAutoScanHint('');
      return;
    }

    // Allow immediate first scan when Auto-Scan is turned on
    motionSinceLastScanRef.current = true;
    steadyTicksRef.current = 0;
    setAutoScanHint('Hold card in frame...');

    const steadyMaxDelta = sensitivity === 'high' ? 14 : sensitivity === 'normal' ? 9 : 5.5;
    const motionResetDelta = sensitivity === 'high' ? 17 : sensitivity === 'normal' ? 14 : 11;
    const requiredTicks = sensitivity === 'high' ? 1 : sensitivity === 'normal' ? 2 : 3;
    const cooldownMs = sensitivity === 'high' ? 1800 : sensitivity === 'normal' ? 2200 : 2600;

    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 48;
    sampleCanvas.height = 64;
    const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

    const interval = setInterval(() => {
      const video = videoRef.current;
      if (!video || !sampleCtx || video.readyState < 2 || scanningRef.current) return;

      const box = computeCardFrameInVideo(video, cardFrameRef.current);
      sampleCtx.drawImage(video, box.x, box.y, box.w, box.h, 0, 0, 48, 64);
      const curr = sampleCtx.getImageData(0, 0, 48, 64).data;
      const prev = prevSamplePixelsRef.current;

      if (prev && prev.length === curr.length) {
        let diffSum = 0;
        const count = curr.length / 4;
        for (let i = 0; i < curr.length; i += 4) {
          diffSum +=
            (Math.abs(curr[i] - prev[i]) +
              Math.abs(curr[i + 1] - prev[i + 1]) +
              Math.abs(curr[i + 2] - prev[i + 2])) /
            3;
        }
        const meanDelta = diffSum / count;

        if (meanDelta > motionResetDelta) {
          motionSinceLastScanRef.current = true;
          lastAutoScannedCardIdRef.current = null;
          steadyTicksRef.current = 0;
          setAutoScanHint('Card moving — hold steady...');
        } else if (meanDelta <= steadyMaxDelta) {
          steadyTicksRef.current += 1;
          const cooledDown = Date.now() - lastAutoScanAtRef.current > cooldownMs;
          if (motionSinceLastScanRef.current && steadyTicksRef.current >= requiredTicks && cooledDown) {
            motionSinceLastScanRef.current = false;
            steadyTicksRef.current = 0;
            setAutoScanHint('Scanning!');
            void processCardRegion(video, box, true);
          } else if (motionSinceLastScanRef.current) {
            setAutoScanHint('Locking on...');
          } else {
            setAutoScanHint('Swap next card (or tap frame)');
          }
        }
      }

      prevSamplePixelsRef.current = new Uint8ClampedArray(curr);
    }, 350);

    return () => clearInterval(interval);
  }, [isOpen, cameraReady, autoScanEnabled, sensitivity, processCardRegion, zoomedScannedCard, showPrintingPicker]);

  // Fallback: handle native phone camera capture or photo library upload
  const handleFilePhotoSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Assume full card fills ~88% of centered portrait photo (or best centered 63:88 card box)
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      let cw = iw * 0.9;
      let ch = cw * (88 / 63);
      if (ch > ih * 0.92) {
        ch = ih * 0.92;
        cw = ch * (63 / 88);
      }
      const box = {
        x: Math.max(0, (iw - cw) / 2),
        y: Math.max(0, (ih - ch) / 2),
        w: Math.min(iw, cw),
        h: Math.min(ih, ch)
      };
      void processCardRegion(img, box).finally(() => URL.revokeObjectURL(url));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setScanMessage('Could not load that image file.');
    };
    img.src = url;
  };

  // Manual quick-fix search when user edits the recognized OCR name
  const handleManualQueryMatch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = editableQuery.trim();
    if (q.length < 2) return;
    setManualSearching(true);
    setScanMessage(null);
    try {
      const res = await fetch('/api/scryfall/ocr-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawTitle: q,
          setCode: detectedSetInfo.setCode,
          collectorNumber: detectedSetInfo.collectorNumber,
          isManualQuery: true
        })
      });
      if (res.ok) {
        const data: OcrMatchResponse = await res.json();
        setCandidates(data.candidates || []);
        setMatchedCard(data.bestMatch || null);
        setMatchConfidence(data.confidence || 0);
        setMatchSource(data.matchSource || 'manual');
        if (data.bestMatch) {
          if (activeStagedKey) {
            updateStagedEntry(activeStagedKey, prev => ({
              ...prev,
              card: data.bestMatch!,
              candidates: data.candidates || [data.bestMatch!],
              confidence: data.confidence || 0,
              unitTcg: getCardUnitTcgPrice(data.bestMatch!, prev.finish)
            }));
          } else if (!autoAddEnabled) {
            stageScannedCard(data.bestMatch, data.candidates || [data.bestMatch], data.confidence || 0);
          }
        } else {
          setScanMessage(`No card found matching "${q}".`);
        }
      }
    } catch {
      setScanMessage('Search failed — check connection.');
    } finally {
      setManualSearching(false);
    }
  };

  const sessionStats = useMemo(() => {
    const totalCards = sessionHistory.reduce((s, item) => s + item.quantity, 0);
    const totalTcg =
      Math.round(sessionHistory.reduce((s, item) => s + item.unitTcg * item.quantity, 0) * 100) / 100;
    return { totalCards, totalTcg };
  }, [sessionHistory]);

  const stagedStats = useMemo(() => {
    const totalCards = stagedCards.reduce((s, item) => s + item.quantity, 0);
    const totalTcg =
      Math.round(stagedCards.reduce((s, item) => s + item.unitTcg * item.quantity, 0) * 100) / 100;
    return { totalCards, totalTcg };
  }, [stagedCards]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/92 backdrop-blur-sm sm:p-4">
      <div className="bg-slate-900 border-0 sm:border sm:border-slate-700/80 sm:rounded-2xl w-full h-full sm:h-[92vh] sm:max-w-5xl flex flex-col shadow-2xl overflow-hidden">
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 bg-slate-950/90 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-400 shrink-0">
              <Camera className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-100 flex items-center gap-2 truncate">
                <span>Card Camera Scanner</span>
                {ocrStatus === 'loading_engine' && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-bold inline-flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Loading OCR {ocrProgressPct > 0 ? `${ocrProgressPct}%` : '...'}
                  </span>
                )}
                {ocrStatus === 'error' && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-200 text-[10px] font-bold inline-flex items-center gap-1"
                    title={ocrErrorMsg || 'OCR failed to load'}
                  >
                    <AlertCircle className="w-3 h-3" />
                    OCR Error
                  </span>
                )}
                {ocrStatus === 'ready' && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold hidden sm:inline-flex items-center gap-1">
                    <Sparkles className="w-3 h-3" />
                    OCR Ready
                  </span>
                )}
              </h3>
              <p className="text-[11px] text-slate-400 truncate hidden sm:block">
                Line up the card inside the frame to scan name &amp; set directly into your Collection
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {sessionStats.totalCards > 0 && (
              <div className="px-2.5 py-1 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[11px] font-mono font-bold">
                +{sessionStats.totalCards} ({formatUsd(sessionStats.totalTcg)})
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 transition cursor-pointer"
              title="Close Scanner"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Sticky Session Settings Strip (Binder, Finish, Condition, Auto-Add) */}
        <div className="px-3 sm:px-4 py-2 bg-slate-950/70 border-b border-slate-800 flex flex-wrap items-center gap-2 text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] uppercase font-bold text-slate-400 hidden sm:inline">Binder:</span>
            <select
              value={location}
              onChange={e => setLocation(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-semibold text-xs max-w-[145px]"
              title="Destination Binder / Location"
            >
              {allLocations.map(loc => (
                <option key={loc} value={loc}>
                  {loc}
                </option>
              ))}
            </select>
          </div>

          {/* Finish Toggle Pills */}
          <div className="flex items-center bg-slate-900 rounded-lg p-0.5 border border-slate-800">
            {(['nonfoil', 'foil', 'etched'] as FinishType[]).map(f => (
              <button
                key={f}
                type="button"
                onClick={() => setFinish(f)}
                className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                  finish === f
                    ? f === 'foil'
                      ? 'bg-amber-500 text-slate-950'
                      : f === 'etched'
                        ? 'bg-purple-500 text-white'
                        : 'bg-slate-700 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {f === 'nonfoil' ? 'Normal' : f === 'foil' ? '✨ Foil' : 'Etched'}
              </button>
            ))}
          </div>

          <select
            value={condition}
            onChange={e => setCondition(e.target.value as ConditionType)}
            className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-slate-200 font-semibold text-xs"
            title="Card Condition"
          >
            <option value="NM">NM</option>
            <option value="LP">LP</option>
            <option value="MP">MP</option>
            <option value="HP">HP</option>
            <option value="DMG">DMG</option>
          </select>

          <select
            value={sensitivity}
            onChange={e => setSensitivity(e.target.value as 'high' | 'normal' | 'strict')}
            className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-sky-300 font-bold text-xs"
            title="Auto-Scan sensitivity (Strict prevents false scans on non-card objects)"
          >
            <option value="strict">Sensitivity: Strict</option>
            <option value="normal">Sensitivity: Normal</option>
            <option value="high">Sensitivity: High</option>
          </select>

          <label
            className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-bold text-slate-300 cursor-pointer select-none"
            title="Automatically add high-confidence matches straight into your Collection"
          >
            <input
              type="checkbox"
              checked={autoAddEnabled}
              onChange={e => setAutoAddEnabled(e.target.checked)}
              className="rounded border-slate-600 text-emerald-500 focus:ring-emerald-500"
            />
            <span>Auto-Add</span>
          </label>

          <button
            type="button"
            onClick={() => setShowMobileInspector(prev => !prev)}
            className={`lg:hidden px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
              showMobileInspector
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-slate-900 text-slate-300 border-slate-700'
            }`}
            title="Show or hide manual card search & details"
          >
            {showMobileInspector ? 'Hide Edit' : 'Edit / Fix'}
          </button>
        </div>

        {/* Main Responsive Split Body: Camera Viewfinder + Match & Session Panel */}
        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 overflow-hidden">
          {/* LEFT / TOP: Live Camera Viewfinder (fills screen right down to Added Cards Slider on mobile & desktop) */}
          <div className="lg:col-span-7 flex-1 min-h-0 relative bg-black flex flex-col items-center justify-end overflow-hidden">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${cameraReady ? 'opacity-100' : 'opacity-20'}`}
            />

            {/* Top Floating Camera Controls Bar (keeps bottom of scanning box 100% clear & flush with slider!) */}
            <div className="absolute top-2.5 inset-x-3 flex items-center justify-between gap-2 z-10">
              {/* Left Utility Controls */}
              <div className="flex items-center gap-1.5">
                {torchSupported && (
                  <button
                    type="button"
                    onClick={toggleTorch}
                    className={`p-2 rounded-full border backdrop-blur-md transition cursor-pointer ${
                      torchOn
                        ? 'bg-amber-500 text-slate-950 border-amber-300'
                        : 'bg-slate-950/80 text-slate-200 border-slate-700 hover:bg-slate-800'
                    }`}
                    title={torchOn ? 'Turn Flash Off' : 'Turn Flash On'}
                  >
                    {torchOn ? <Zap className="w-4 h-4" /> : <ZapOff className="w-4 h-4" />}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setFacingMode(prev => (prev === 'environment' ? 'user' : 'environment'))}
                  className="p-2 rounded-full bg-slate-950/80 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur-md transition cursor-pointer"
                  title="Flip Front / Rear Camera"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setAutoScanEnabled(prev => !prev)}
                  className={`px-2.5 py-1.5 rounded-full border backdrop-blur-md text-[11px] font-extrabold flex items-center gap-1 transition cursor-pointer ${
                    autoScanEnabled
                      ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow-md'
                      : 'bg-slate-950/80 text-slate-200 border-slate-700 hover:bg-slate-800'
                  }`}
                  title="Automatically scan whenever a card is held steady in the frame"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  <span>Auto</span>
                </button>
              </div>

              {/* Center Shutter Scan Button */}
              <button
                type="button"
                disabled={scanning || !cameraReady}
                onClick={handleScanLiveFrame}
                className="px-4 py-2 rounded-full bg-amber-500 hover:bg-amber-400 active:scale-95 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-xl shadow-amber-500/25 border border-amber-200 transition cursor-pointer"
              >
                {scanning ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Scanning...</span>
                  </>
                ) : (
                  <>
                    <Camera className="w-3.5 h-3.5" />
                    <span>Scan Card</span>
                  </>
                )}
              </button>

              {/* Right Native Photo / Upload Button */}
              <button
                type="button"
                disabled={scanning}
                onClick={() => fileInputRef.current?.click()}
                className="px-2.5 py-1.5 rounded-full bg-slate-950/80 hover:bg-slate-800 text-slate-200 border border-slate-700 backdrop-blur-md text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer"
                title="Take a photo with your phone's native camera or upload a card image"
              >
                <Upload className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden sm:inline">Photo</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFilePhotoSelected}
                className="hidden"
              />
            </div>

            {/* Card Alignment Overlay (Exact 63:88 MTG Ratio) — Positioned UP with bottom flush/even with the Added Cards Slider */}
            {cameraReady && (
              <div
                onClick={() => !scanning && handleScanLiveFrame()}
                className="absolute inset-0 flex items-end justify-center pt-14 pb-1 px-3 cursor-pointer"
              >
                <div
                  ref={cardFrameRef}
                  className={`relative h-full max-h-[460px] aspect-[63/88] rounded-2xl border-2 transition-all duration-200 ${
                    scanErrorPulse
                      ? 'border-rose-500 shadow-[0_0_0_9999px_rgba(2,6,23,0.62),0_0_30px_rgba(244,63,94,0.75)]'
                      : scanPulse
                        ? 'border-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.58),0_0_30px_rgba(52,211,153,0.7)]'
                        : scanning
                          ? 'border-amber-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.62)]'
                          : 'border-amber-400/85 shadow-[0_0_0_9999px_rgba(2,6,23,0.58)]'
                  }`}
                >
                  {/* Corner Brackets */}
                  <div className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-amber-400 rounded-tl-xl" />
                  <div className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-amber-400 rounded-tr-xl" />
                  <div className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-amber-400 rounded-bl-xl" />
                  <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-amber-400 rounded-br-xl" />

                  {/* Highlighted Generous Title Bar Guide */}
                  <div className="absolute top-[2.5%] left-[3%] w-[85%] h-[19%] rounded-md border border-dashed border-amber-300/90 bg-amber-400/10 flex items-center justify-center">
                    <span className="text-[9px] font-black uppercase tracking-wider text-amber-200 drop-shadow">
                      Card Name Zone (Tap to Scan)
                    </span>
                  </div>

                  {/* Highlighted Bottom-Left Set / Collector # Guide */}
                  <div className="absolute bottom-[1.5%] left-[2%] w-[56%] h-[14%] rounded-md border border-dashed border-sky-300/80 bg-sky-400/10 flex items-center justify-center">
                    <span className="text-[8px] font-extrabold uppercase tracking-wider text-sky-200 drop-shadow">
                      Set / #
                    </span>
                  </div>

                  {autoScanEnabled && autoScanHint && !scanning && (
                    <div className="absolute top-1/2 -translate-y-1/2 inset-x-3 flex justify-center pointer-events-none">
                      <span className="px-2.5 py-1 rounded-full bg-slate-950/80 border border-emerald-400/50 text-emerald-200 text-[10px] font-bold shadow">
                        {autoScanHint}
                      </span>
                    </div>
                  )}

                  {scanning && (
                    <div className="absolute inset-0 bg-amber-500/10 flex items-center justify-center rounded-2xl">
                      <div className="px-3 py-1.5 rounded-full bg-slate-950/90 border border-amber-400/60 text-amber-300 text-xs font-extrabold flex items-center gap-1.5 shadow-lg">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Reading Card...
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Camera Unavailable / Fallback Notice */}
            {!cameraReady && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/85 space-y-3">
                {cameraError ? (
                  <>
                    <AlertCircle className="w-10 h-10 text-amber-400" />
                    <p className="text-xs sm:text-sm text-slate-200 max-w-sm leading-relaxed">{cameraError}</p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer shadow-lg"
                      >
                        <Camera className="w-4 h-4" />
                        Take Photo / Upload Card
                      </button>
                      <button
                        type="button"
                        onClick={() => void startCamera()}
                        className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry Camera
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <Loader2 className="w-8 h-8 text-amber-400 animate-spin" />
                    <div className="text-xs text-slate-300 font-semibold">Starting rear camera...</div>
                  </>
                )}
              </div>
            )}

            {/* Instant Scanned / Added Success Banner inside Viewfinder */}
            {justAddedToast && (
              <div className="absolute top-14 inset-x-4 flex justify-center pointer-events-none z-20">
                <div className="px-3.5 py-2 rounded-full bg-emerald-500 text-slate-950 font-extrabold text-xs shadow-xl flex items-center gap-1.5 max-w-full">
                  <Check className="w-4 h-4 shrink-0" />
                  <span className="truncate">{justAddedToast}</span>
                </div>
              </div>
            )}

            {/* Non-Card / Scan Rejection Error Banner inside Viewfinder */}
            {scanErrorToast && !justAddedToast && (
              <div className="absolute top-14 inset-x-4 flex justify-center pointer-events-none z-20">
                <div className="px-3.5 py-2 rounded-2xl bg-rose-600/95 border border-rose-300/60 text-white font-extrabold text-xs shadow-xl flex items-center gap-1.5 max-w-full">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span className="line-clamp-2">{scanErrorToast}</span>
                </div>
              </div>
            )}
          </div>

          {/* RIGHT (Desktop) / TOGGLEABLE DRAWER (Mobile): Matched Card Confirmation & Session Tray */}
          <div
            className={`lg:col-span-5 ${
              showMobileInspector ? 'flex max-h-[45vh] lg:max-h-none' : 'hidden lg:flex'
            } flex-col min-h-0 lg:border-l border-t lg:border-t-0 border-slate-800 bg-slate-900`}
          >
            <div className="p-3.5 sm:p-4 space-y-3 overflow-y-auto flex-1">
              {/* Editable OCR Quick-Fix Bar */}
              <form onSubmit={handleManualQueryMatch} className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <span>Recognized Card Name (Tap to Edit)</span>
                  {detectedSetInfo.setCode && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/35 text-sky-300 font-mono">
                      Set: {detectedSetInfo.setCode}
                      {detectedSetInfo.collectorNumber ? ` #${detectedSetInfo.collectorNumber}` : ''}
                    </span>
                  )}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={editableQuery}
                    onChange={e => setEditableQuery(e.target.value)}
                    placeholder="Scan a card or type to fix a misread letter..."
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 focus:border-amber-500 text-xs font-semibold text-slate-100 placeholder-slate-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={manualSearching || editableQuery.trim().length < 2}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-amber-300 border border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer shrink-0"
                    title="Re-match edited card name"
                  >
                    {manualSearching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    <span>Match</span>
                  </button>
                </div>
                {lastTitleCropPreview && (
                  <div className="flex items-center gap-2 pt-0.5">
                    <img
                      src={lastTitleCropPreview}
                      alt="Title crop sent to OCR"
                      className="h-8 max-w-[180px] object-contain rounded border border-slate-700 bg-black shrink-0"
                    />
                    <div className="text-[10px] text-slate-500 leading-tight truncate">
                      {ocrRawText ? `OCR read: "${ocrRawText}"` : 'Camera title crop preview'}
                    </div>
                  </div>
                )}
              </form>

              {scanMessage && (
                <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/50 text-rose-200 text-xs leading-relaxed flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{scanMessage}</span>
                </div>
              )}

              {/* Active Matched Card Box */}
              {matchedCard ? (
                <div className="p-3.5 rounded-2xl bg-slate-950 border border-amber-500/45 space-y-3 shadow-lg">
                  <div className="flex gap-3">
                    {matchedCard.image_small ? (
                      <img
                        src={matchedCard.image_small}
                        alt={matchedCard.name}
                        onClick={() => {
                          const zCard: ZoomableCard = { ...matchedCard, finish, quantity };
                          const list: ZoomableCard[] =
                            stagedCards.length > 0
                              ? stagedCards.map(s => ({ ...s.card, finish: s.finish, quantity: s.quantity }))
                              : [zCard];
                          setZoomedCardsList(list);
                          setZoomedScannedCard(zCard);
                        }}
                        title="Click for blown-up card view"
                        className="w-20 h-28 rounded-xl object-cover border border-slate-700 hover:border-amber-400 shrink-0 shadow-md cursor-zoom-in transition"
                      />
                    ) : (
                      <div className="w-20 h-28 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center text-[10px] text-slate-500 text-center p-1 shrink-0">
                        No Image
                      </div>
                    )}

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="font-black text-sm text-slate-100 leading-tight">
                          {matchedCard.name}
                        </div>
                        {matchConfidence > 0 && (
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-extrabold shrink-0 ${
                              matchConfidence >= 88
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            }`}
                            title={`Match source: ${matchSource}`}
                          >
                            {matchConfidence}%
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                        <span className="font-mono font-bold text-amber-300 uppercase">
                          {matchedCard.set_code} #{matchedCard.collector_number}
                        </span>
                        <RarityBadge rarity={matchedCard.rarity} size="xs" />
                        <GameChangerBadge card={matchedCard} variant="symbol" />
                      </div>

                      <div className="text-[11px] text-slate-400 truncate">
                        {matchedCard.set_name}
                      </div>

                      <div className="pt-0.5">
                        <DualPriceBadge card={matchedCard} finish={finish} quantity={quantity} compact />
                      </div>

                      <button
                        type="button"
                        onClick={() => setShowPrintingPicker(true)}
                        className="mt-1 px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-sky-300 font-bold inline-flex items-center gap-1 cursor-pointer transition"
                      >
                        <Layers className="w-3 h-3" />
                        Change Set / Printing
                      </button>
                    </div>
                  </div>

                  {/* Quantity Stepper + Quick Action Button */}
                  <div className="flex items-center gap-2 pt-2 border-t border-slate-800">
                    <div className="flex items-center bg-slate-900 rounded-xl border border-slate-700 p-1">
                      <button
                        type="button"
                        onClick={() => {
                          const nextQ = Math.max(1, quantity - 1);
                          setQuantity(nextQ);
                          if (activeStagedKey) {
                            updateStagedEntry(activeStagedKey, prev => ({ ...prev, quantity: nextQ }));
                          }
                        }}
                        className="p-2 rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="font-mono font-black text-sm text-amber-300 px-2.5">
                        {quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const nextQ = quantity + 1;
                          setQuantity(nextQ);
                          if (activeStagedKey) {
                            updateStagedEntry(activeStagedKey, prev => ({ ...prev, quantity: nextQ }));
                          }
                        }}
                        className="p-2 rounded-lg hover:bg-slate-800 text-slate-200 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>

                    {activeStagedKey ? (
                      <div className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-950/50 border border-emerald-500/40 text-emerald-200 font-bold text-xs flex items-center justify-center gap-1.5">
                        <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>In Tray — Tap Add Below</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={addingCard}
                        onClick={() => void addCardToVault(matchedCard)}
                        className="flex-1 py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-50 text-slate-950 font-black text-sm flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-500/20 transition cursor-pointer"
                      >
                        {addingCard ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Plus className="w-4 h-4" />
                        )}
                        <span>
                          Add {quantity > 1 ? `${quantity}x ` : ''}to {location}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 flex items-center gap-3 text-xs text-slate-400">
                  {lastPreviewThumb ? (
                    <img
                      src={lastPreviewThumb}
                      alt="Last scan"
                      className="w-12 h-16 rounded-lg object-cover border border-slate-700 shrink-0"
                    />
                  ) : (
                    <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-amber-400 shrink-0">
                      <Camera className="w-5 h-5" />
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="font-bold text-slate-200">Ready to Scan</div>
                    <p className="text-[11px] leading-relaxed">
                      Place a card inside the amber frame on your phone camera and tap <strong>Scan Card</strong> (or turn on <strong>Auto</strong> to scan hands-free).
                    </p>
                  </div>
                </div>
              )}

              {/* Alternative Match Candidates Strip */}
              {candidates.length > 1 && (
                <div className="space-y-1.5">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Other Close Matches (Tap to Switch)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {candidates.slice(0, 6).map(c => {
                      const isSel = matchedCard?.scryfall_id === c.scryfall_id;
                      return (
                        <button
                          key={c.scryfall_id}
                          type="button"
                          onClick={() => {
                            setMatchedCard(c);
                            setEditableQuery(c.name);
                            if (activeStagedKey) {
                              updateStagedEntry(activeStagedKey, prev => ({
                                ...prev,
                                card: c,
                                unitTcg: getCardUnitTcgPrice(c, prev.finish)
                              }));
                            }
                          }}
                          className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition cursor-pointer flex items-center gap-1.5 ${
                            isSel
                              ? 'bg-amber-500 text-slate-950 border-amber-300'
                              : 'bg-slate-950 hover:bg-slate-800 text-slate-200 border-slate-800'
                          }`}
                        >
                          <span className="truncate max-w-[140px]">{c.name}</span>
                          <span className="font-mono text-[10px] opacity-75 uppercase">
                            {c.set_code}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Scanned Session Tray */}
              {sessionHistory.length > 0 && (
                <div className="pt-2 border-t border-slate-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-300">
                      Scanned This Session ({sessionStats.totalCards})
                    </span>
                    <button
                      type="button"
                      onClick={handleUndoLastScan}
                      className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-rose-950 hover:text-rose-200 border border-slate-700 text-slate-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition"
                      title="Remove last scanned card from Collection"
                    >
                      <Undo2 className="w-3 h-3" />
                      Undo Last
                    </button>
                  </div>

                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {sessionHistory.map(entry => (
                      <div
                        key={entry.key}
                        onClick={() => {
                          const list: ZoomableCard[] = sessionHistory.map(s => ({
                            ...s.card,
                            finish: s.finish,
                            quantity: s.quantity
                          }));
                          setZoomedCardsList(list);
                          setZoomedScannedCard({
                            ...entry.card,
                            finish: entry.finish,
                            quantity: entry.quantity
                          });
                        }}
                        title="Click for blown-up card view"
                        className="px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-900 border border-slate-800 hover:border-amber-500/40 flex items-center justify-between gap-2 text-xs cursor-zoom-in transition"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {entry.card.image_small && (
                            <img
                              src={entry.card.image_small}
                              alt={entry.card.name}
                              className="w-6 h-8 rounded object-cover border border-slate-700 shrink-0"
                            />
                          )}
                          <div className="min-w-0">
                            <div className="font-bold text-slate-100 truncate">
                              {entry.quantity}x {entry.card.name}
                            </div>
                            <div className="text-[10px] text-slate-400 truncate">
                              {entry.card.set_code.toUpperCase()} • {entry.finish} • {entry.location}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono font-bold text-sky-300 text-[11px] shrink-0">
                          {formatUsd(entry.unitTcg * entry.quantity)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* BOTTOM SLIDING TEMPORARY STORAGE BAR (Verify scanned cards before clicking Add) */}
        {(!autoAddEnabled || stagedCards.length > 0) && (
          <div className="shrink-0 bg-slate-950/95 border-t border-slate-700/90 px-3 sm:px-4 py-2.5 flex items-center gap-3 shadow-[0_-8px_24px_rgba(0,0,0,0.45)]">
            {/* Horizontal Sliding Scanned Cards Strip */}
            <div
              ref={stagingSliderRef}
              className="flex-1 min-w-0 flex items-center gap-2 overflow-x-auto pb-1 snap-x"
            >
              {stagedCards.length === 0 ? (
                <div className="flex items-center gap-2 text-xs text-slate-400 py-2 px-1">
                  <ScanLine className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">
                    Auto-scan active — scanned cards appear here so you can verify them, then tap <strong className="text-emerald-300">Add</strong>.
                  </span>
                </div>
              ) : (
                stagedCards.map(entry => {
                  const isActive = activeStagedKey === entry.key;
                  return (
                    <div
                      key={entry.key}
                      onClick={() => {
                        setActiveStagedKey(entry.key);
                        setMatchedCard(entry.card);
                        setEditableQuery(entry.card.name);
                        setCandidates(entry.candidates || [entry.card]);
                        setMatchConfidence(entry.confidence);
                        setQuantity(entry.quantity);
                        const list: ZoomableCard[] = stagedCards.map(s => ({
                          ...s.card,
                          finish: s.finish,
                          quantity: s.quantity
                        }));
                        setZoomedCardsList(list);
                        setZoomedScannedCard({
                          ...entry.card,
                          finish: entry.finish,
                          quantity: entry.quantity
                        });
                      }}
                      className={`snap-start shrink-0 w-[215px] sm:w-[235px] p-2 rounded-xl border flex items-center gap-2 transition cursor-zoom-in ${
                        isActive
                          ? 'bg-amber-500/15 border-amber-400 ring-1 ring-amber-400/50'
                          : 'bg-slate-900 border-slate-800 hover:border-amber-400/60'
                      }`}
                      title="Click for blown-up card view"
                    >
                      {entry.card.image_small ? (
                        <img
                          src={entry.card.image_small}
                          alt={entry.card.name}
                          className="w-9 h-12 rounded-md object-cover border border-slate-700 shrink-0"
                        />
                      ) : (
                        <div className="w-9 h-12 rounded-md bg-slate-800 border border-slate-700 shrink-0" />
                      )}

                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-start justify-between gap-1">
                          <div className="text-[11px] font-bold text-slate-100 truncate">
                            {entry.card.name}
                          </div>
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              updateStagedEntry(entry.key, () => null);
                              if (activeStagedKey === entry.key) setActiveStagedKey(null);
                            }}
                            className="p-0.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-950/60 cursor-pointer shrink-0"
                            title="Remove from scanned tray"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="flex items-center gap-1 text-[10px] text-slate-400 font-mono">
                          <span className="text-amber-300 uppercase font-bold">{entry.card.set_code}</span>
                          {entry.finish !== 'nonfoil' && (
                            <span className="px-1 rounded bg-amber-500/20 text-amber-200 uppercase text-[9px] font-bold">
                              {entry.finish}
                            </span>
                          )}
                          <span className="text-sky-300 ml-auto font-bold">
                            {formatUsd(entry.unitTcg * entry.quantity)}
                          </span>
                        </div>

                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-[9px] text-slate-500 truncate max-w-[85px]">
                            {entry.location}
                          </span>
                          <div
                            className="inline-flex items-center gap-1 bg-slate-950 rounded-lg border border-slate-800 px-1 py-0.5"
                            onClick={e => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                updateStagedEntry(entry.key, prev =>
                                  prev.quantity <= 1 ? null : { ...prev, quantity: prev.quantity - 1 }
                                )
                              }
                              className="p-0.5 text-slate-300 hover:text-white cursor-pointer"
                              title="Decrease quantity"
                            >
                              <Minus className="w-2.5 h-2.5" />
                            </button>
                            <span className="font-mono font-extrabold text-[10px] text-amber-300 px-1">
                              {entry.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateStagedEntry(entry.key, prev => ({
                                  ...prev,
                                  quantity: prev.quantity + 1
                                }))
                              }
                              className="p-0.5 text-slate-300 hover:text-white cursor-pointer"
                              title="Increase quantity"
                            >
                              <Plus className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Right Pinned Summary + Clean "Add" Button */}
            <div className="shrink-0 flex items-center gap-2.5 pl-2 border-l border-slate-800">
              {stagedStats.totalCards > 0 && (
                <div className="text-right hidden sm:block">
                  <div className="text-[11px] font-extrabold text-slate-100 font-mono">
                    {stagedStats.totalCards} card{stagedStats.totalCards === 1 ? '' : 's'}
                  </div>
                  <div className="text-[10px] font-mono font-bold text-sky-300">
                    {formatUsd(stagedStats.totalTcg)}
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={stagedCards.length === 0 || addingAllStaged}
                onClick={() => void handleAddAllStagedCards()}
                className="px-5 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed text-slate-950 font-black text-sm flex items-center gap-1.5 shadow-lg shadow-emerald-500/25 transition cursor-pointer shrink-0"
                title={
                  stagedStats.totalCards > 0
                    ? `Add all ${stagedStats.totalCards} verified card(s) to your Collection`
                    : 'Scan cards first to verify and add'
                }
              >
                {addingAllStaged ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>Add</span>
                {stagedStats.totalCards > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-slate-950/20 text-slate-950 font-mono text-xs font-black">
                    {stagedStats.totalCards}
                  </span>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Blown-Up Card View Modal for Scanned Cards */}
      {zoomedScannedCard && (
        <CardZoomModal
          card={zoomedScannedCard}
          cardsList={zoomedCardsList}
          onClose={() => setZoomedScannedCard(null)}
          onSelectCard={next => {
            setZoomedScannedCard(next);
            const matchingStaged = stagedCards.find(s => s.card.scryfall_id === next.scryfall_id);
            if (matchingStaged) {
              setActiveStagedKey(matchingStaged.key);
              setMatchedCard(matchingStaged.card);
              setEditableQuery(matchingStaged.card.name);
              setQuantity(matchingStaged.quantity);
            }
          }}
          onOpenPrintingPicker={c => {
            const matchingStaged = stagedCards.find(s => s.card.scryfall_id === c.scryfall_id);
            if (matchingStaged) {
              setActiveStagedKey(matchingStaged.key);
              setMatchedCard(matchingStaged.card);
            }
            setZoomedScannedCard(null);
            setShowPrintingPicker(true);
          }}
        />
      )}

      {/* Printing / Set Switcher inside Scanner */}
      {showPrintingPicker && matchedCard && (
        <PrintingPickerModal
          cardName={matchedCard.name}
          currentScryfallId={matchedCard.scryfall_id}
          onClose={() => setShowPrintingPicker(false)}
          onSelectPrinting={newPrinting => {
            setMatchedCard(newPrinting);
            if (activeStagedKey) {
              updateStagedEntry(activeStagedKey, prev => ({
                ...prev,
                card: newPrinting,
                unitTcg: getCardUnitTcgPrice(newPrinting, prev.finish)
              }));
            }
            setShowPrintingPicker(false);
          }}
        />
      )}
    </div>
  );
};
