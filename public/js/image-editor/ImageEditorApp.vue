<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import logo from "../../tatum-logo.png";
import AdjustmentsPanel from "./components/AdjustmentsPanel.vue";
import MarkupPanel from "./components/MarkupPanel.vue";
import ExportPanel from "./components/ExportPanel.vue";
import RepairPanel from "./components/RepairPanel.vue";
import InpaintPanel from "./components/InpaintPanel.vue";
import LibraryPicker from "../shared/LibraryPicker.vue";
import { libraryItemToFile, uploadLibraryFile } from "../library-api.js";
import { libraryParamsFromInpaint } from "../library-params.js";
import AuthUserButton from '../auth/AuthUserButton.vue';
import { createTask, pollTask } from "../api.js";
import { processPixels } from "./core/pixels.js";
import { applyRetouch, sourcePoint } from "./core/retouch.js";
import { createInpaintMask } from "./core/inpaint-mask.js";

const fileInput = ref(null),
  preview = ref(null),
  stage = ref(null),
  maskOverlay = ref(null);
const libraryOpen = ref(false);
const file = ref(null),
  bitmap = ref(null),
  fileName = ref(""),
  error = ref(""),
  notice = ref("");
const toast = ref(null);
let toastTimer = 0;
function showToast(message, type) {
  if (!message) return;
  toast.value = { message, type };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = null; }, 5000);
}
const draggingFile = ref(false);
const panMode = ref(false),
  zoom = ref(1),
  panDrag = ref(null),
  panOffset = reactive({ x: 0, y: 0 });
const stageViewStyle = computed(() => ({
  aspectRatio: stageRatio.value,
  transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom.value})`,
}));
const activeTool = ref("crop"),
  selectedAnnotation = ref(-1),
  cropDrag = ref(null),
  draggingAnnotation = ref(null);
const repairMode = ref("brush"),
  brushSize = ref(64),
  samplePoint = ref(null),
  repairDrag = ref(null),
  fillSelection = ref(null);
const pickingSample = ref(false),
  repairHover = ref(null);
const inpaintMode = ref("brush"),
  inpaintBrushSize = ref(80),
  inpaintPrompt = ref(""),
  inpaintCount = ref(1),
  inpaintFeather = ref(8),
  inpaintPreserveOutside = ref(true),
  inpaintStrokes = ref(0),
  inpaintHasMask = ref(false),
  inpaintBusy = ref(false),
  inpaintStage = ref(""),
  inpaintProgress = ref(0),
  inpaintVariants = ref([]),
  inpaintSelected = ref(0),
  inpaintError = ref(""),
  inpaintHover = ref(null);
let inpaintMask = null;
let inpaintDragging = false;
let inpaintTaskToken = 0;
const inpaintCursorStyle = computed(() => {
  if (!inpaintHover.value || !stage.value) return {};
  const width = (inpaintBrushSize.value / Math.max(1, state.canvasWidth)) * 100;
  const height = (inpaintBrushSize.value / Math.max(1, state.canvasHeight)) * 100;
  return {
    left: `${inpaintHover.value.x * 100}%`,
    top: `${inpaintHover.value.y * 100}%`,
    width: `${width}%`,
    height: `${height}%`,
  };
});
const brushCursorStyle = computed(() => {
  if (!repairHover.value || !stage.value) return {};
  const width = (brushSize.value / Math.max(1, state.canvasWidth)) * 100;
  const height = (brushSize.value / Math.max(1, state.canvasHeight)) * 100;
  return {
    left: `${repairHover.value.x * 100}%`,
    top: `${repairHover.value.y * 100}%`,
    width: `${width}%`,
    height: `${height}%`,
  };
});
const hasChanges = computed(() => Boolean(bitmap.value));
const tabs = [
  ["crop", "裁剪与画布"],
  ["adjust", "调色"],
  ["repair", "修复填补"],
  ["inpaint", "AI 重绘"],
  ["markup", "文字标注"],
  ["export", "导出"],
];
const baseAdjustment = () => ({
  brightness: 0,
  contrast: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  exposure: 0,
  highlights: 0,
  shadows: 0,
  sharpen: 0,
});
const state = reactive({
  rotate: 0,
  flipX: false,
  flipY: false,
  ratio: "free",
  crop: { x: 0, y: 0, w: 1, h: 1 },
  width: 0,
  height: 0,
  canvasWidth: 0,
  canvasHeight: 0,
  background: "#ffffff",
  adjustments: baseAdjustment(),
  annotations: [],
  retouch: [],
  output: { format: "png", quality: 0.92 },
});
const history = [],
  future = [];
const historyVersion = ref(0);
const canUndo = computed(() => (historyVersion.value, history.length > 0));
const canRedo = computed(() => (historyVersion.value, future.length > 0));
let drawFrame = 0;
const cropBox = reactive({ x: 0, y: 0, w: 1, h: 1 });
const imageWidthDraft = ref(0),
  imageHeightDraft = ref(0);
const canvasWidthDraft = ref(0),
  canvasHeightDraft = ref(0);
const currentRatio = computed(() =>
  state.ratio === "free"
    ? null
    : Number(state.ratio.split(":")[0]) / Number(state.ratio.split(":")[1]),
);
const stageRatio = computed(() =>
  state.canvasWidth && state.canvasHeight
    ? `${state.canvasWidth}/${state.canvasHeight}`
    : "4/3",
);
const aspectOptions = [
  { value: "free", label: "自由比例" },
  { value: "1:1", label: "1:1 方形" },
  { value: "4:3", label: "4:3" },
  { value: "3:4", label: "3:4" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
];

function cloneState() {
  return JSON.parse(
    JSON.stringify({
      rotate: state.rotate,
      flipX: state.flipX,
      flipY: state.flipY,
      ratio: state.ratio,
      crop: state.crop,
      width: state.width,
      height: state.height,
      canvasWidth: state.canvasWidth,
      canvasHeight: state.canvasHeight,
      background: state.background,
      adjustments: state.adjustments,
      annotations: state.annotations,
      retouch: state.retouch,
    }),
  );
}
function captureEntry() {
  return { state: cloneState(), bitmap: bitmap.value };
}
function bitmapInStacks(target) {
  return (
    history.some((entry) => entry.bitmap === target) ||
    future.some((entry) => entry.bitmap === target)
  );
}
function releaseBitmap(target) {
  if (!target || target === bitmap.value || bitmapInStacks(target)) return;
  target.close?.();
}
function disposeHistory() {
  const stale = new Set();
  for (const entry of [...history, ...future]) {
    if (entry.bitmap && entry.bitmap !== bitmap.value) stale.add(entry.bitmap);
  }
  history.length = 0;
  future.length = 0;
  for (const staleBitmap of stale) staleBitmap.close?.();
  historyVersion.value++;
}
function snapshot() {
  if (!bitmap.value) return;
  history.push(captureEntry());
  if (history.length > 40) releaseBitmap(history.shift().bitmap);
  future.length = 0;
  historyVersion.value++;
}
function restore(entry) {
  const saved = entry.state;
  const swapped = Boolean(entry.bitmap && entry.bitmap !== bitmap.value);
  if (swapped) bitmap.value = entry.bitmap;
  Object.assign(state, saved);
  state.adjustments = { ...baseAdjustment(), ...saved.adjustments };
  state.crop = { ...saved.crop };
  Object.assign(cropBox, { x: 0, y: 0, w: 1, h: 1 });
  state.annotations = saved.annotations.map((a) => ({ ...a }));
  state.retouch = (saved.retouch || []).map((op) => structuredClone(op));
  imageWidthDraft.value = state.width;
  imageHeightDraft.value = state.height;
  canvasWidthDraft.value = state.canvasWidth;
  canvasHeightDraft.value = state.canvasHeight;
  historyVersion.value++;
  if (swapped) resetInpaintMask({ noticeMessage: true });
  scheduleDraw();
}
function undo() {
  if (!history.length) return;
  future.push(captureEntry());
  restore(history.pop());
}
function redo() {
  if (!future.length) return;
  history.push(captureEntry());
  if (history.length > 40) releaseBitmap(history.shift().bitmap);
  restore(future.pop());
}
function applyUpdate(key, value) {
  snapshot();
  state[key] = value;
}
function resetCrop() {
  Object.assign(cropBox, { x: 0, y: 0, w: 1, h: 1 });
  state.crop = { ...cropBox };
}
function orientSize() {
  const swap = state.rotate % 180 !== 0;
  return {
    width: swap ? bitmap.value.height : bitmap.value.width,
    height: swap ? bitmap.value.width : bitmap.value.height,
  };
}
function loadSource() {
  if (!bitmap.value) return null;
  const original = document.createElement("canvas");
  original.width = bitmap.value.width;
  original.height = bitmap.value.height;
  const originalContext = original.getContext("2d", {
    willReadFrequently: true,
  });
  originalContext.drawImage(bitmap.value, 0, 0);
  const pending =
    repairDrag.value?.kind === "brush" ? [repairDrag.value.operation] : [];
  if (state.retouch.length || pending.length) {
    const image = originalContext.getImageData(
      0,
      0,
      original.width,
      original.height,
    );
    for (const operation of [...state.retouch, ...pending])
      applyRetouch(image, operation);
    originalContext.putImageData(image, 0, 0);
  }
  const source = document.createElement("canvas");
  const { width, height } = orientSize();
  source.width = width;
  source.height = height;
  const ctx = source.getContext("2d", { willReadFrequently: true });
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((state.rotate * Math.PI) / 180);
  ctx.scale(state.flipX ? -1 : 1, state.flipY ? -1 : 1);
  ctx.drawImage(original, -original.width / 2, -original.height / 2);
  ctx.restore();
  return source;
}
function colorProcess(canvas) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (Object.values(state.adjustments).every((value) => !Number(value))) return;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  image.data.set(processPixels(image, state.adjustments));
  ctx.putImageData(image, 0, 0);
}
function drawAnnotations(ctx, w, h, showSelection = true) {
  state.annotations.forEach((item, index) => {
    const x = item.x * w,
      y = item.y * h,
      aw = item.width * w,
      ah = item.height * h;
    ctx.save();
    ctx.globalAlpha = item.opacity ?? 1;
    ctx.strokeStyle = item.color || "#4f8f21";
    ctx.fillStyle = item.color || "#4f8f21";
    ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.004);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (item.type === "text") {
      ctx.font = `${Math.max(8, ((item.fontSize || 36) * w) / Math.max(1, state.width))}px ${getComputedStyle(document.body).fontFamily}`;
      ctx.textBaseline = "top";
      String(item.text || "")
        .split("\n")
        .forEach((line, lineIndex) =>
          ctx.fillText(
            line,
            x,
            y +
              ((lineIndex * (item.fontSize || 36) * h) /
                Math.max(1, state.height)) *
                1.25,
          ),
        );
    } else if (item.type === "arrow") {
      ctx.beginPath();
      ctx.moveTo(x, y + ah);
      ctx.lineTo(x + aw, y);
      const head = Math.min(aw, ah) * 0.28;
      ctx.lineTo(x + aw - head, y + head * 0.3);
      ctx.moveTo(x + aw, y);
      ctx.lineTo(x + aw - head * 0.3, y + head);
      ctx.stroke();
    } else if (item.type === "circle") {
      ctx.beginPath();
      ctx.ellipse(
        x + aw / 2,
        y + ah / 2,
        Math.abs(aw / 2),
        Math.abs(ah / 2),
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    } else ctx.strokeRect(x, y, aw, ah);
    if (showSelection && index === selectedAnnotation.value) {
      ctx.globalAlpha = 1;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#4f8f21";
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 4, y - 4, aw + 8, ah + 8);
    }
    ctx.restore();
  });
}
function render(target = preview.value, showSelection = true) {
  if (!preview.value || !bitmap.value) return;
  try {
    const oriented = loadSource(),
      c = state.crop;
    const sx = Math.max(0, Math.floor(c.x * oriented.width)),
      sy = Math.max(0, Math.floor(c.y * oriented.height));
    const sw = Math.max(
        1,
        Math.min(oriented.width - sx, Math.floor(c.w * oriented.width)),
      ),
      sh = Math.max(
        1,
        Math.min(oriented.height - sy, Math.floor(c.h * oriented.height)),
      );
    const cropped = document.createElement("canvas");
    cropped.width = sw;
    cropped.height = sh;
    cropped.getContext("2d").drawImage(oriented, sx, sy, sw, sh, 0, 0, sw, sh);
    const w = Math.max(1, Math.min(12000, Math.round(state.width || sw))),
      h = Math.max(1, Math.min(12000, Math.round(state.height || sh)));
    if (w * h > 50000000)
      throw new Error("图片尺寸过大，请降低调整后的宽高（最多 5000 万像素）");
    const out = document.createElement("canvas");
    out.width = Math.max(w, state.canvasWidth || w);
    out.height = Math.max(h, state.canvasHeight || h);
    if (out.width * out.height > 24000000)
      throw new Error("画布尺寸过大，请降低宽高（最多 2400 万像素）");
    const ctx = out.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = state.background || "#ffffff";
    ctx.fillRect(0, 0, out.width, out.height);
    const ox = Math.round((out.width - w) / 2),
      oy = Math.round((out.height - h) / 2);
    ctx.drawImage(cropped, 0, 0, sw, sh, ox, oy, w, h);
    const pixels = ctx.getImageData(ox, oy, w, h);
    const temp = document.createElement("canvas");
    temp.width = w;
    temp.height = h;
    temp.getContext("2d").putImageData(pixels, 0, 0);
    colorProcess(temp);
    ctx.drawImage(temp, ox, oy);
    drawAnnotations(ctx, out.width, out.height, showSelection);
    target.width = out.width;
    target.height = out.height;
    target.getContext("2d").clearRect(0, 0, out.width, out.height);
    target.getContext("2d").drawImage(out, 0, 0);
    state.canvasWidth = out.width;
    state.canvasHeight = out.height;
    return true;
  } catch (e) {
    error.value = e.message;
    return false;
  }
}
function scheduleDraw() {
  cancelAnimationFrame(drawFrame);
  drawFrame = requestAnimationFrame(() => render());
}
async function importFile(input) {
  const next = input instanceof File ? input : input?.target?.files?.[0];
  if (!next) return;
  if (!next.type.startsWith("image/") || next.type === "image/svg+xml") {
    error.value = "请选择 PNG、JPEG 或 WebP 等栅格图片";
    return;
  }
  if (next.size > 100 * 1024 * 1024) {
    error.value = "单张图片不能超过 100 MB";
    return;
  }
  try {
    const loaded = await createImageBitmap(next);
    if (loaded.width * loaded.height > 24000000) {
      loaded.close();
      throw new Error("图片超过 2400 万像素，请先缩小后导入");
    }
    const previous = bitmap.value;
    disposeHistory();
    bitmap.value = loaded;
    previous?.close?.();
    file.value = next;
    fileName.value = next.name;
    error.value = "";
    notice.value = "图片已在本机打开";
    state.rotate = 0;
    state.flipX = false;
    state.flipY = false;
    state.width = loaded.width;
    state.height = loaded.height;
    state.canvasWidth = loaded.width;
    state.canvasHeight = loaded.height;
    imageWidthDraft.value = loaded.width;
    imageHeightDraft.value = loaded.height;
    canvasWidthDraft.value = loaded.width;
    canvasHeightDraft.value = loaded.height;
    state.crop = { x: 0, y: 0, w: 1, h: 1 };
    Object.assign(cropBox, state.crop);
    state.ratio = "free";
    state.background = "#ffffff";
    state.adjustments = baseAdjustment();
    state.annotations = [];
    state.retouch = [];
    samplePoint.value = null;
    fillSelection.value = null;
    selectedAnnotation.value = -1;
    discardInpaintTask();
    inpaintHover.value = null;
    resetInpaintMask();
    scheduleDraw();
  } catch (e) {
    error.value = e.message || "无法读取图片";
  }
  if (input?.target) input.target.value = "";
}
async function onLibraryPick(items) {
  libraryOpen.value = false;
  const item = Array.isArray(items) ? items[0] : null;
  if (!item) return;
  try {
    const picked = await libraryItemToFile(item);
    await importFile(picked);
  } catch (e) {
    error.value = e.message || "读取素材失败";
  }
}
function onDrop(event) {
  draggingFile.value = false;
  const dropped = [...event.dataTransfer.files].find((f) =>
    f.type.startsWith("image/"),
  );
  if (dropped) importFile(dropped);
}
function onDragOver(event) {
  if ([...event.dataTransfer.types].includes("Files")) draggingFile.value = true;
}
function panStart(event) {
  if (!bitmap.value || !panMode.value || event.button !== 0) return;
  event.preventDefault();
  stage.value.setPointerCapture(event.pointerId);
  panDrag.value = { x: event.clientX, y: event.clientY, startX: panOffset.x, startY: panOffset.y };
}
function panMove(event) {
  if (!panDrag.value) return;
  panOffset.x = panDrag.value.startX + event.clientX - panDrag.value.x;
  panOffset.y = panDrag.value.startY + event.clientY - panDrag.value.y;
}
function panEnd() {
  panDrag.value = null;
}
function rotate(delta) {
  snapshot();
  const old = { ...state.crop },
    turn = (delta + 360) % 360;
  if (turn === 90)
    state.crop = { x: 1 - old.y - old.h, y: old.x, w: old.h, h: old.w };
  else if (turn === 180)
    state.crop = {
      x: 1 - old.x - old.w,
      y: 1 - old.y - old.h,
      w: old.w,
      h: old.h,
    };
  else state.crop = { x: old.y, y: 1 - old.x - old.w, w: old.h, h: old.w };
  state.rotate = (state.rotate + turn) % 360;
  const size = orientSize();
  state.width = Math.max(1, Math.round(state.crop.w * size.width));
  state.height = Math.max(1, Math.round(state.crop.h * size.height));
  state.canvasWidth = state.width;
  state.canvasHeight = state.height;
  imageWidthDraft.value = state.width;
  imageHeightDraft.value = state.height;
  canvasWidthDraft.value = state.width;
  canvasHeightDraft.value = state.height;
  Object.assign(cropBox, { x: 0, y: 0, w: 1, h: 1 });
  scheduleDraw();
}
function flip(axis) {
  snapshot();
  if (axis === "x") {
    state.flipX = !state.flipX;
    state.crop.x = 1 - state.crop.x - state.crop.w;
  } else {
    state.flipY = !state.flipY;
    state.crop.y = 1 - state.crop.y - state.crop.h;
  }
  scheduleDraw();
}
function setRatio(value) {
  state.ratio = value;
  if (value === "free") return;
  const ratio =
    (currentRatio.value * (stage.value?.clientHeight || 1)) /
    (stage.value?.clientWidth || 1);
  let { x, y, w, h } = cropBox;
  if (w / h > ratio) {
    const nw = h * ratio;
    x += (w - nw) / 2;
    w = nw;
  } else {
    const nh = w / ratio;
    y += (h - nh) / 2;
    h = nh;
  }
  Object.assign(cropBox, { x, y, w, h });
  scheduleDraw();
}
function stagePoint(event) {
  const rect = stage.value.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}
function cropStart(event) {
  if (
    !bitmap.value ||
    activeTool.value !== "crop" ||
    event.target.closest(".im-crop-apply")
  )
    return;
  const p = stagePoint(event);
  cropDrag.value = { x: p.x, y: p.y };
  Object.assign(cropBox, { x: p.x, y: p.y, w: 0, h: 0 });
  stage.value.setPointerCapture(event.pointerId);
}
function cropMove(event) {
  if (cropDrag.value) {
    const p = stagePoint(event);
    let x = Math.min(p.x, cropDrag.value.x),
      y = Math.min(p.y, cropDrag.value.y),
      w = Math.abs(p.x - cropDrag.value.x),
      h = Math.abs(p.y - cropDrag.value.y);
    const ratio =
      (currentRatio.value * (stage.value?.clientHeight || 1)) /
      (stage.value?.clientWidth || 1);
    if (ratio) {
      if (w / h > ratio) w = h * ratio;
      else h = w / ratio;
      if (p.x < cropDrag.value.x) x = cropDrag.value.x - w;
      if (p.y < cropDrag.value.y) y = cropDrag.value.y - h;
    }
    Object.assign(cropBox, {
      x: Math.max(0, x),
      y: Math.max(0, y),
      w: Math.min(w, 1 - x),
      h: Math.min(h, 1 - y),
    });
  }
}
function commitCrop() {
  const prior = { ...state.crop },
    local = { ...cropBox };
  state.crop = {
    x: prior.x + local.x * prior.w,
    y: prior.y + local.y * prior.h,
    w: local.w * prior.w,
    h: local.h * prior.h,
  };
  const oriented = orientSize();
  state.width = Math.max(1, Math.round(state.crop.w * oriented.width));
  state.height = Math.max(1, Math.round(state.crop.h * oriented.height));
  state.canvasWidth = state.width;
  state.canvasHeight = state.height;
  Object.assign(cropBox, { x: 0, y: 0, w: 1, h: 1 });
  scheduleDraw();
}
function cropEnd() {
  if (!cropDrag.value) return;
  cropDrag.value = null;
  if (cropBox.w < 0.015 || cropBox.h < 0.015)
    Object.assign(cropBox, { x: 0, y: 0, w: 1, h: 1 });
}
function applyCrop() {
  if (
    cropBox.w < 0.01 ||
    cropBox.h < 0.01 ||
    (cropBox.w === 1 && cropBox.h === 1)
  )
    return;
  snapshot();
  commitCrop();
  imageWidthDraft.value = state.width;
  imageHeightDraft.value = state.height;
  canvasWidthDraft.value = state.canvasWidth;
  canvasHeightDraft.value = state.canvasHeight;
}
function resizeImageLive() {
  const w = Math.round(Number(imageWidthDraft.value)),
    h = Math.round(Number(imageHeightDraft.value));
  if (!bitmap.value || !w || !h || w < 1 || h < 1 || w * h > 24000000) return;
  const nextWidth = Math.min(12000, w), nextHeight = Math.min(12000, h);
  if (state.width === nextWidth && state.height === nextHeight) return;
  snapshot();
  state.width = nextWidth;
  state.height = nextHeight;
  state.canvasWidth = Math.max(state.canvasWidth, state.width);
  state.canvasHeight = Math.max(state.canvasHeight, state.height);
  canvasWidthDraft.value = state.canvasWidth;
  canvasHeightDraft.value = state.canvasHeight;
  error.value = "";
  scheduleDraw();
}
function extendCanvasLive() {
  const w = Math.round(Number(canvasWidthDraft.value)),
    h = Math.round(Number(canvasHeightDraft.value));
  if (!bitmap.value || !w || !h || w < 1 || h < 1 || w * h > 24000000) return;
  const nextWidth = Math.max(state.width, Math.min(12000, w));
  const nextHeight = Math.max(state.height, Math.min(12000, h));
  if (state.canvasWidth === nextWidth && state.canvasHeight === nextHeight) return;
  snapshot();
  state.canvasWidth = nextWidth;
  state.canvasHeight = nextHeight;
  canvasWidthDraft.value = state.canvasWidth;
  canvasHeightDraft.value = state.canvasHeight;
  error.value = "";
  scheduleDraw();
}
function receiveAdjustments(value) {
  if (!file.value) return;
  state.adjustments = value;
  scheduleDraw();
}
function receiveAnnotations(value) {
  snapshot();
  state.annotations = value.map((a) => ({ ...a }));
  scheduleDraw();
}
function selectAnnotation(index) {
  selectedAnnotation.value = index;
  scheduleDraw();
}
function startAnnotationDrag(event) {
  if (
    !["move", "markup"].includes(activeTool.value) ||
    selectedAnnotation.value < 0
  )
    return;
  const a = state.annotations[selectedAnnotation.value];
  if (!a) return;
  snapshot();
  draggingAnnotation.value = { start: stagePoint(event), x: a.x, y: a.y };
  stage.value.setPointerCapture(event.pointerId);
}
function moveAnnotation(event) {
  if (!draggingAnnotation.value) return;
  const p = stagePoint(event),
    d = draggingAnnotation.value,
    dx = p.x - d.start.x,
    dy = p.y - d.start.y;
  state.annotations = state.annotations.map((a, i) =>
    i === selectedAnnotation.value
      ? {
          ...a,
          x: Math.max(0, Math.min(1 - a.width, d.x + dx)),
          y: Math.max(0, Math.min(1 - a.height, d.y + dy)),
        }
      : a,
  );
  scheduleDraw();
}
function endAnnotationDrag() {
  if (draggingAnnotation.value) {
    draggingAnnotation.value = null;
  }
}
function repairPointerDown(event) {
  if (!bitmap.value || activeTool.value !== "repair" || event.button !== 0)
    return;
  event.preventDefault();
  const point = stagePoint(event);
  const original = sourcePoint(
    point,
    state,
    bitmap.value.width,
    bitmap.value.height,
  );
  if (!original) {
    error.value = "请在图片内操作，扩展的画布区域不能作为修复素材";
    return;
  }
  if (event.altKey || pickingSample.value) {
    samplePoint.value = { ...point, source: original };
    pickingSample.value = false;
    error.value = "";
    return;
  }
  if (!samplePoint.value) {
    error.value = "请先按住 Alt 并点击图片取样";
    return;
  }
  error.value = "";
  stage.value.setPointerCapture(event.pointerId);
  if (repairMode.value === "brush") {
    const oriented = orientSize();
    const scaleX = (oriented.width * state.crop.w) / state.width;
    const scaleY = (oriented.height * state.crop.h) / state.height;
    repairDrag.value = {
      kind: "brush",
      operation: {
        kind: "brush",
        radius: Math.min(
          600,
          Math.max(1, (brushSize.value / 2) * Math.sqrt(scaleX * scaleY)),
        ),
        offset: {
          x: samplePoint.value.source.x - original.x,
          y: samplePoint.value.source.y - original.y,
        },
        points: [original],
      },
    };
    scheduleDraw();
  } else {
    repairDrag.value = { kind: "fill", start: point };
    fillSelection.value = { x: point.x, y: point.y, w: 0, h: 0 };
  }
}
function repairPointerMove(event) {
  repairHover.value = stagePoint(event);
  if (!repairDrag.value) return;
  const point = stagePoint(event);
  if (repairDrag.value.kind === "brush") {
    const original = sourcePoint(
      point,
      state,
      bitmap.value.width,
      bitmap.value.height,
    );
    if (!original) return;
    const operation = repairDrag.value.operation;
    const previous = operation.points.at(-1);
    if (
      Math.hypot(
        (original.x - previous.x) * bitmap.value.width,
        (original.y - previous.y) * bitmap.value.height,
      ) <
      operation.radius * 0.15
    )
      return;
    operation.points.push(original);
    scheduleDraw();
    return;
  }
  const start = repairDrag.value.start;
  fillSelection.value = {
    x: Math.min(start.x, point.x),
    y: Math.min(start.y, point.y),
    w: Math.abs(point.x - start.x),
    h: Math.abs(point.y - start.y),
  };
}
function repairPointerUp(cancelled = false) {
  if (!repairDrag.value) return;
  if (!cancelled && repairDrag.value.kind === "brush") {
    snapshot();
    state.retouch.push(JSON.parse(JSON.stringify(repairDrag.value.operation)));
  }
  if (cancelled) fillSelection.value = null;
  repairDrag.value = null;
  scheduleDraw();
}
function applySampleFill() {
  if (
    !samplePoint.value ||
    !fillSelection.value ||
    fillSelection.value.w < 0.005 ||
    fillSelection.value.h < 0.005
  )
    return;
  const box = fillSelection.value;
  const start = sourcePoint(
    { x: box.x, y: box.y },
    state,
    bitmap.value.width,
    bitmap.value.height,
  );
  const end = sourcePoint(
    { x: box.x + box.w, y: box.y + box.h },
    state,
    bitmap.value.width,
    bitmap.value.height,
  );
  if (!start || !end) {
    error.value = "填补选区需要完整位于图片内";
    return;
  }
  snapshot();
  state.retouch.push({
    kind: "fill",
    sample: { ...samplePoint.value.source },
    box: {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      w: Math.abs(end.x - start.x),
      h: Math.abs(end.y - start.y),
    },
  });
  fillSelection.value = null;
  scheduleDraw();
}
function clearRetouch() {
  if (!state.retouch.length) return;
  snapshot();
  state.retouch = [];
  fillSelection.value = null;
  samplePoint.value = null;
  scheduleDraw();
}
function onStagePointerDown(event) {
  if (panMode.value) panStart(event);
  else if (activeTool.value === "crop") cropStart(event);
  else if (activeTool.value === "repair") repairPointerDown(event);
  else if (activeTool.value === "inpaint") inpaintPointerDown(event);
  else startAnnotationDrag(event);
}
function onStagePointerMove(event) {
  if (panMode.value) panMove(event);
  else if (activeTool.value === "crop") cropMove(event);
  else if (activeTool.value === "repair") repairPointerMove(event);
  else if (activeTool.value === "inpaint") inpaintPointerMove(event);
  else moveAnnotation(event);
}
function onStagePointerUp() {
  if (panMode.value) panEnd();
  else if (activeTool.value === "crop") cropEnd();
  else if (activeTool.value === "repair") repairPointerUp();
  else if (activeTool.value === "inpaint") inpaintPointerUp();
  else endAnnotationDrag();
}
function cancelStagePointer() {
  cropDrag.value = null;
  draggingAnnotation.value = null;
  panEnd();
  repairPointerUp(true);
  inpaintPointerUp();
}
function drawCropOverlay() {
  return {
    left: `${cropBox.x * 100}%`,
    top: `${cropBox.y * 100}%`,
    width: `${cropBox.w * 100}%`,
    height: `${cropBox.h * 100}%`,
  };
}
function drawFillOverlay() {
  const box = fillSelection.value || { x: 0, y: 0, w: 0, h: 0 };
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
  };
}
/* ---------- AI 局部重绘（蒙版 + 生成任务） ---------- */
function discardInpaintTask() {
  inpaintTaskToken++;
  inpaintBusy.value = false;
  inpaintStage.value = "";
  inpaintProgress.value = 0;
}
function drawInpaintOverlay() {
  const canvas = maskOverlay.value;
  if (!canvas || !inpaintMask) return;
  inpaintMask.renderOverlay(canvas);
}
function syncInpaintState() {
  inpaintStrokes.value = inpaintMask ? inpaintMask.strokeCount : 0;
  inpaintHasMask.value = Boolean(inpaintMask && inpaintMask.hasContent());
  drawInpaintOverlay();
}
function clearInpaintResults() {
  inpaintVariants.value = [];
  inpaintSelected.value = 0;
}
function ensureInpaintMask() {
  const w = Math.max(1, Math.round(state.canvasWidth || 0));
  const h = Math.max(1, Math.round(state.canvasHeight || 0));
  if (!bitmap.value || !w || !h) return null;
  if (!inpaintMask) {
    inpaintMask = createInpaintMask(w, h);
  } else if (inpaintMask.width !== w || inpaintMask.height !== h) {
    inpaintMask.resize(w, h);
    inpaintStrokes.value = 0;
    inpaintHasMask.value = false;
    clearInpaintResults();
  }
  return inpaintMask;
}
function resetInpaintMask({ noticeMessage = false } = {}) {
  const had = inpaintHasMask.value || inpaintVariants.value.length > 0;
  const w = Math.max(1, Math.round(state.canvasWidth || 0));
  const h = Math.max(1, Math.round(state.canvasHeight || 0));
  if (!bitmap.value || !w || !h) {
    inpaintMask = null;
  } else if (inpaintMask) {
    inpaintMask.resize(w, h);
  } else {
    inpaintMask = createInpaintMask(w, h);
  }
  if (inpaintBusy.value) discardInpaintTask();
  inpaintStrokes.value = 0;
  inpaintHasMask.value = false;
  inpaintDragging = false;
  inpaintError.value = "";
  clearInpaintResults();
  if (noticeMessage && had) notice.value = "画布已变化，已清空局部重绘选区";
  drawInpaintOverlay();
}
function inpaintPointerDown(event) {
  if (
    !bitmap.value ||
    activeTool.value !== "inpaint" ||
    event.button !== 0 ||
    inpaintBusy.value
  )
    return;
  event.preventDefault();
  const mask = ensureInpaintMask();
  if (!mask) return;
  const point = stagePoint(event);
  inpaintDragging = true;
  inpaintError.value = "";
  clearInpaintResults();
  mask.beginStroke({
    x: point.x * state.canvasWidth,
    y: point.y * state.canvasHeight,
    size: inpaintBrushSize.value,
    erase: inpaintMode.value === "erase",
  });
  inpaintHover.value = point;
  inpaintStrokes.value = mask.strokeCount;
  if (inpaintMode.value !== "erase") inpaintHasMask.value = true;
  drawInpaintOverlay();
  stage.value?.setPointerCapture?.(event.pointerId);
}
function inpaintPointerMove(event) {
  const point = stagePoint(event);
  inpaintHover.value = point;
  if (!inpaintDragging || !inpaintMask) return;
  inpaintMask.extendStroke({
    x: point.x * state.canvasWidth,
    y: point.y * state.canvasHeight,
  });
  drawInpaintOverlay();
}
function inpaintPointerUp() {
  if (!inpaintDragging) return;
  inpaintDragging = false;
  if (inpaintMask) {
    inpaintMask.endStroke();
    inpaintStrokes.value = inpaintMask.strokeCount;
    inpaintHasMask.value = inpaintMask.hasContent();
  }
  drawInpaintOverlay();
}
function undoInpaintStroke() {
  if (!inpaintMask || inpaintBusy.value || !inpaintMask.undoStroke()) return;
  inpaintError.value = "";
  clearInpaintResults();
  syncInpaintState();
}
function clearInpaintMask() {
  if (!inpaintMask || inpaintBusy.value || !inpaintMask.strokeCount) return;
  inpaintMask.clear();
  inpaintError.value = "";
  clearInpaintResults();
  syncInpaintState();
}
function onStagePointerLeave() {
  repairHover.value = null;
  inpaintHover.value = null;
}
function createFlattenedDataURL(mime = "image/png") {
  return new Promise((resolve, reject) => {
    if (!bitmap.value) {
      reject(new Error("请先导入图片"));
      return;
    }
    const canvas = document.createElement("canvas");
    if (!render(canvas, false)) {
      reject(new Error(error.value || "图片合成失败"));
      return;
    }
    try {
      resolve({
        dataUrl: canvas.toDataURL(mime),
        width: canvas.width,
        height: canvas.height,
      });
    } catch (err) {
      reject(err);
    }
  });
}
async function submitInpaint() {
  if (inpaintBusy.value || !bitmap.value) return;
  const prompt = inpaintPrompt.value.trim();
  if (!prompt) {
    inpaintError.value = "请填写修改描述";
    return;
  }
  const mask = ensureInpaintMask();
  if (!mask || !mask.hasContent()) {
    inpaintError.value = "请先涂抹需要重绘的区域";
    return;
  }
  inpaintError.value = "";
  clearInpaintResults();
  const token = ++inpaintTaskToken;
  inpaintBusy.value = true;
  inpaintStage.value = "正在准备画布";
  inpaintProgress.value = 0;
  try {
    const flat = await createFlattenedDataURL("image/png");
    if (token !== inpaintTaskToken) return;
    if (mask.width !== flat.width || mask.height !== flat.height) {
      throw new Error("画布尺寸已变化，请重新涂抹选区后再试");
    }
    const maskDataUrl = mask.toDataURL();
    const { taskId } = await createTask("image2image", {
      prompt,
      negativePrompt: "",
      style: "none",
      skill: "",
      op: "inpaint",
      refImages: [flat.dataUrl],
      mask: maskDataUrl,
      ratio: "source",
      strength: 0.85,
      count: inpaintCount.value,
      feather: inpaintFeather.value,
      preserveOutside: inpaintPreserveOutside.value,
    });
    if (token !== inpaintTaskToken) return;
    inpaintStage.value = "正在重绘";
    const info = await pollTask(taskId, (tick) => {
      if (token !== inpaintTaskToken) return;
      inpaintStage.value = tick.stage || "正在重绘";
      inpaintProgress.value = Math.max(
        0,
        Math.min(100, Number(tick.progress) || 0),
      );
    });
    if (token !== inpaintTaskToken) return;
    if (info.status !== "succeeded") {
      throw new Error(info.error || "局部重绘失败");
    }
    const items = Array.isArray(info.items)
      ? info.items.filter((item) => item && item.dataUrl)
      : [];
    if (!items.length) throw new Error("未返回重绘结果");
    inpaintVariants.value = items;
    inpaintSelected.value = 0;
    inpaintProgress.value = 100;
    inpaintStage.value = "重绘完成";
    notice.value = `局部重绘完成，共 ${items.length} 张`;
  } catch (err) {
    if (token !== inpaintTaskToken) return;
    inpaintError.value = err?.message || "局部重绘失败";
  } finally {
    if (token === inpaintTaskToken) inpaintBusy.value = false;
  }
}
const inpaintSaving = ref(false);
async function saveInpaintVariantToLibrary() {
  if (inpaintSaving.value || inpaintBusy.value) return;
  const index = inpaintVariants.value[inpaintSelected.value] ? inpaintSelected.value : 0;
  const variant = inpaintVariants.value[index];
  if (!variant?.dataUrl) {
    inpaintError.value = "请先选择一张重绘结果";
    return;
  }
  inpaintSaving.value = true;
  try {
    const response = await fetch(variant.dataUrl);
    if (!response.ok) throw new Error("重绘结果读取失败");
    const blob = await response.blob();
    const base = (fileName.value || "image").replace(/\.[^.]+$/, "") || "image";
    const file = new File([blob], `${base}-inpaint-${index + 1}.png`, {
      type: blob.type || "image/png",
    });
    const item = await uploadLibraryFile(file, undefined, libraryParamsFromInpaint({
      prompt: inpaintPrompt.value,
      count: inpaintCount.value,
      feather: inpaintFeather.value,
      preserveOutside: inpaintPreserveOutside.value,
    }));
    notice.value = `已存入素材库：${item?.name || file.name}`;
  } catch (err) {
    inpaintError.value = err?.message || "存入素材库失败";
  } finally {
    inpaintSaving.value = false;
  }
}
const inpaintApplying = ref(false);
async function applyInpaintVariant() {
  if (inpaintApplying.value || inpaintBusy.value || !bitmap.value) return;
  const variant = inpaintVariants.value[inpaintSelected.value] || inpaintVariants.value[0];
  if (!variant?.dataUrl) {
    inpaintError.value = "请先选择一张重绘结果";
    return;
  }
  inpaintApplying.value = true;
  const baseBitmap = bitmap.value;
  try {
    const response = await fetch(variant.dataUrl);
    if (!response.ok) throw new Error("重绘结果读取失败");
    const next = await createImageBitmap(await response.blob());
    if (next.width * next.height > 24000000) {
      next.close();
      throw new Error("重绘结果超过 2400 万像素，无法应用");
    }
    if (bitmap.value !== baseBitmap) {
      next.close();
      throw new Error("底图已变化，请重新选择重绘结果");
    }
    snapshot();
    bitmap.value = next;
    state.rotate = 0;
    state.flipX = false;
    state.flipY = false;
    state.width = next.width;
    state.height = next.height;
    state.canvasWidth = next.width;
    state.canvasHeight = next.height;
    imageWidthDraft.value = next.width;
    imageHeightDraft.value = next.height;
    canvasWidthDraft.value = next.width;
    canvasHeightDraft.value = next.height;
    state.crop = { x: 0, y: 0, w: 1, h: 1 };
    Object.assign(cropBox, state.crop);
    state.ratio = "free";
    state.background = "#ffffff";
    state.adjustments = baseAdjustment();
    state.annotations = [];
    state.retouch = [];
    samplePoint.value = null;
    fillSelection.value = null;
    selectedAnnotation.value = -1;
    inpaintHover.value = null;
    resetInpaintMask();
    notice.value = "重绘结果已应用到画布，可撤销";
    scheduleDraw();
  } catch (err) {
    inpaintError.value = err?.message || "应用重绘结果失败";
  } finally {
    inpaintApplying.value = false;
  }
}
function createOutputBlob() {
  return new Promise((resolve, reject) => {
    if (!bitmap.value) {
      reject(new Error("请先导入图片"));
      return;
    }
    const format = state.output.format,
      mime = format === "jpeg" ? "image/jpeg" : `image/${format}`,
      canvas = document.createElement("canvas");
    if (!render(canvas, false)) {
      reject(new Error("图片导出失败"));
      return;
    }
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error("图片导出失败"));
        else resolve({ blob, mime, ext: format === "jpeg" ? "jpg" : format });
      },
      mime,
      format === "png" ? undefined : state.output.quality,
    );
  });
}
function download() {
  if (!bitmap.value) return;
  createOutputBlob()
    .then(({ blob, ext }) => {
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.value.replace(/\.[^.]+$/, "")}-edited.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notice.value = "图片已导出，原文件保持不变";
    })
    .catch((err) => {
      error.value = err?.message || "图片导出失败";
    });
}
const savingLibrary = ref(false);
async function saveToLibrary() {
  if (savingLibrary.value || !bitmap.value) return;
  savingLibrary.value = true;
  try {
    const { blob, mime, ext } = await createOutputBlob();
    const base = fileName.value.replace(/\.[^.]+$/, "") || "image";
    const file = new File([blob], `${base}-edited.${ext}`, { type: mime });
    const item = await uploadLibraryFile(file);
    notice.value = `已存入素材库：${item?.name || file.name}`;
  } catch (err) {
    error.value = err?.message || "存入素材库失败";
  } finally {
    savingLibrary.value = false;
  }
}
watch(
  () => [
    state.rotate,
    state.flipX,
    state.flipY,
    state.width,
    state.height,
    state.canvasWidth,
    state.canvasHeight,
    ...Object.values(state.crop),
  ],
  () => {
    samplePoint.value = null;
    fillSelection.value = null;
    if (!bitmap.value) return;
    resetInpaintMask({ noticeMessage: true });
  },
);
watch([activeTool, repairMode], () => {
  repairPointerUp(true);
  fillSelection.value = null;
  repairHover.value = null;
  inpaintHover.value = null;
  pickingSample.value = false;
  if (activeTool.value !== "inpaint") return;
  nextTick(() => {
    if (activeTool.value !== "inpaint" || !bitmap.value) return;
    ensureInpaintMask();
    drawInpaintOverlay();
  });
});
function keydown(e) {
  if (
    e.target instanceof HTMLElement &&
    (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) ||
      e.target.isContentEditable)
  )
    return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
  }
}
watch(
  () => ({
    a: { ...state.adjustments },
    w: state.width,
    h: state.height,
    cw: state.canvasWidth,
    ch: state.canvasHeight,
    crop: { ...state.crop },
    anns: state.annotations.map((a) => ({ ...a })),
    retouch: state.retouch,
    bg: state.background,
    format: state.output.format,
  }),
  () => scheduleDraw(),
  { deep: true },
);
watch(error, (message) => showToast(message, "error"));
watch(notice, (message) => showToast(message, "notice"));
onMounted(() => {
  window.addEventListener("keydown", keydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", keydown);
  cancelAnimationFrame(drawFrame);
  clearTimeout(toastTimer);
  inpaintTaskToken++;
  disposeHistory();
  bitmap.value?.close?.();
});
</script>

<template>
  <header class="topbar">
    <a class="brand ie-brand" href="/"
      ><img :src="logo" class="logo" alt="Tatum" />
      <div class="brand-text">
        <h1>Tatum</h1>
        <p>图片编辑 · 本地轻松修改</p>
      </div></a
    >
    <div class="ie-topbar-tools">
      <AuthUserButton />
      <input ref="fileInput" type="file" hidden accept="image/*" @change="importFile" />
      <button class="ie-button" :disabled="!canUndo" @click="undo">↶ 撤销</button>
      <button class="ie-button" :disabled="!canRedo" @click="redo">↷ 重做</button>
      <button class="ie-button" title="从素材库选择已入库的图片" @click="libraryOpen = true">素材库</button>
      <button class="ie-button ie-primary" @click="fileInput.click()">＋ 导入图片</button>
      <button class="ie-button ie-primary" :disabled="!hasChanges" @click="download">导出图片</button>
      <button
        class="ie-button"
        :disabled="!hasChanges || savingLibrary"
        title="把当前编辑结果复制一份到素材库"
        @click="saveToLibrary"
      >
        {{ savingLibrary ? "正在存入…" : "存入素材库" }}
      </button>
    </div>
  </header>
  <main class="ie-shell" @dragover.prevent="onDragOver" @drop.prevent="onDrop">
    <div v-if="toast" class="ie-toast" :class="`is-${toast.type}`" :role="toast.type === 'error' ? 'alert' : 'status'">{{ toast.message }}</div>
    <div class="ie-workspace">
      <section class="ie-card ie-stage-card">
        <div
          class="ie-stage-wrap"
          :class="{ 'is-dragging-file': draggingFile }"
          @dragover.prevent.stop="onDragOver"
          @drop.prevent.stop="onDrop"
        >
          <div
            v-if="bitmap"
            ref="stage"
            class="ie-stage"
            :class="{ 'ie-repair-cursor': activeTool === 'repair', 'ie-inpaint-cursor': activeTool === 'inpaint' && !panMode, 'ie-pan-cursor': panMode }"
            :style="stageViewStyle"
            @pointerdown="onStagePointerDown"
            @pointermove="onStagePointerMove"
            @pointerup="onStagePointerUp"
            @pointercancel="cancelStagePointer"
            @lostpointercapture="cancelStagePointer"
            @pointerleave="onStagePointerLeave"
          >
            <canvas ref="preview" />
            <canvas
              v-if="activeTool === 'inpaint'"
              ref="maskOverlay"
              class="ie-mask-overlay"
              aria-hidden="true"
            />
            <div
              v-if="activeTool === 'crop'"
              class="ie-crop-overlay"
              :class="{ 'is-dragging': cropDrag }"
              :style="drawCropOverlay()"
            >
              <span>裁剪区域</span>
            </div>
            <button
              v-if="activeTool === 'crop'"
              class="ie-crop-apply"
              @pointerdown.stop
              @click.stop="applyCrop"
            >
              应用裁剪
            </button>
            <div
              v-if="activeTool === 'repair' && fillSelection"
              class="ie-repair-selection"
              :style="drawFillOverlay()"
            >
              <span>填补目标区域</span>
            </div>
            <span
              v-if="activeTool === 'repair' && samplePoint"
              class="ie-sample-marker"
              :style="{
                left: `${samplePoint.x * 100}%`,
                top: `${samplePoint.y * 100}%`,
              }"
              aria-label="已取样位置"
              >＋</span
            >
            <span
              v-if="
                activeTool === 'repair' &&
                repairMode === 'brush' &&
                repairHover &&
                !pickingSample
              "
              class="ie-brush-cursor"
              :style="brushCursorStyle"
            />
            <span
              v-if="
                activeTool === 'inpaint' &&
                inpaintHover &&
                !panMode &&
                !inpaintBusy
              "
              class="ie-mask-cursor"
              :class="{ 'is-erase': inpaintMode === 'erase' }"
              :style="inpaintCursorStyle"
            />
          </div>
          <button v-else class="ie-empty" @click="fileInput.click()">
            <span>＋</span><b>导入一张图片开始编辑</b
            >
          </button>
        </div>
        <div v-if="bitmap" class="ie-stage-footer">
          <span>{{ `${bitmap.width} × ${bitmap.height} px` }}</span>
          <span>Ctrl / ⌘ Z 撤销</span>
        </div>
      </section>
      <aside class="ie-card ie-sidebar">
        <div class="ie-tabs" role="tablist" aria-label="编辑工具">
          <button
            v-for="t in tabs"
            :key="t[0]"
            role="tab"
            :aria-selected="activeTool === t[0]"
            :class="{ active: activeTool === t[0] }"
            @click="activeTool = t[0]"
          >
            {{ t[1] }}
          </button>
        </div>
        <div class="ie-tool-content" :class="{ 'is-disabled': !bitmap }">
          <section v-if="activeTool === 'crop'" class="ie-controls">
            <label class="ie-field"
              ><span>裁剪比例</span
              ><select
                :value="state.ratio"
                @change="setRatio($event.target.value)"
              >
                <option
                  v-for="opt in aspectOptions"
                  :key="opt.value"
                  :value="opt.value"
                >
                  {{ opt.label }}
                </option>
              </select></label
            >
            <div class="ie-action-grid">
              <button class="ie-button" :class="{ 'ie-selected': panMode }" @click="panMode = !panMode">✥ 移动画布</button>
              <button class="ie-button" @click="rotate(270)">↶ 左旋 90°</button
              ><button class="ie-button" @click="rotate(90)">↷ 右旋 90°</button
              ><button class="ie-button" @click="flip('x')">↔ 水平翻转</button
              ><button class="ie-button" @click="flip('y')">↕ 垂直翻转</button>
            </div>
            <label class="ie-field ie-zoom-field"><span>预览缩放 <b>{{ Math.round(zoom * 100) }}%</b></span><input v-model.number="zoom" type="range" min="0.5" max="2.5" step="0.05" /></label>
            <hr />
            <h3>尺寸与画布</h3>
            <div class="ie-size-row">
              <label class="ie-field"
                ><span>图片宽度 px</span
                ><input
                  v-model.number="imageWidthDraft"
                  type="number"
                  min="1"
                  max="12000"
                  @input="resizeImageLive" /></label
              ><label class="ie-field"
                ><span>图片高度 px</span
                ><input
                  v-model.number="imageHeightDraft"
                  type="number"
                  min="1"
                  max="12000"
                  @input="resizeImageLive" /></label>
            </div>
            <div class="ie-size-row">
              <label class="ie-field"
                ><span>画布宽度 px</span
                ><input
                  v-model.number="canvasWidthDraft"
                  type="number"
                  min="1"
                  max="12000"
                  @input="extendCanvasLive" /></label
              ><label class="ie-field"
                ><span>画布高度 px</span
                ><input
                  v-model.number="canvasHeightDraft"
                  type="number"
                  min="1"
                  max="12000"
                  @input="extendCanvasLive" /></label>
            </div>
            <label class="ie-field"
              ><span>画布背景色</span
              ><input
                v-model="state.background"
                type="color"
                @focus="snapshot" /></label>
          </section>
          <AdjustmentsPanel
            v-if="activeTool === 'adjust'"
            :model-value="state.adjustments"
            :disabled="!bitmap"
            @update:model-value="receiveAdjustments"
            @edit-start="snapshot"
          />
          <RepairPanel
            v-if="activeTool === 'repair'"
            v-model:mode="repairMode"
            v-model:brush-size="brushSize"
            :picking="pickingSample"
            :has-repairs="state.retouch.length > 0"
            :has-sample="Boolean(samplePoint)"
            :has-selection="
              Boolean(
                fillSelection &&
                  fillSelection.w > 0.005 &&
                  fillSelection.h > 0.005,
              )
            "
            @pick="pickingSample = !pickingSample"
            @apply-fill="applySampleFill"
            @clear="clearRetouch"
          />
          <InpaintPanel
            v-if="activeTool === 'inpaint'"
            v-model:mode="inpaintMode"
            v-model:brush-size="inpaintBrushSize"
            v-model:prompt="inpaintPrompt"
            v-model:count="inpaintCount"
            v-model:feather="inpaintFeather"
            v-model:preserve-outside="inpaintPreserveOutside"
            :disabled="!bitmap"
            :has-mask="inpaintHasMask"
            :can-undo="inpaintStrokes > 0"
            :busy="inpaintBusy"
            :stage="inpaintStage"
            :progress="inpaintProgress"
            :variants="inpaintVariants"
            :selected="inpaintSelected"
            :applying="inpaintApplying"
            :saving="inpaintSaving"
            :error="inpaintError"
            @undo-stroke="undoInpaintStroke"
            @clear-mask="clearInpaintMask"
            @submit="submitInpaint"
            @select-variant="inpaintSelected = $event"
            @apply="applyInpaintVariant"
            @save-library="saveInpaintVariantToLibrary"
          />
          <MarkupPanel
            v-if="activeTool === 'markup'"
            :model-value="state.annotations"
            :selected-index="selectedAnnotation"
            @update:model-value="receiveAnnotations"
            @select="selectAnnotation"
          />
          <ExportPanel v-if="activeTool === 'export'" v-model="state.output" />
        </div>
      </aside>
    </div>
  </main>
  <LibraryPicker
    v-if="libraryOpen"
    kind="image"
    :multiple="false"
    :max="1"
    title="从素材库选择图片"
    @close="libraryOpen = false"
    @confirm="onLibraryPick"
  />
</template>

