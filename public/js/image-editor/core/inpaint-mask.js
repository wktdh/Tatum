// 局部重绘蒙版（离屏 canvas）管理：绘制、擦除、撤销笔画、清空、叠加层渲染与导出 PNG。
//
// 约定：蒙版内部与导出 PNG 均为「白色不透明 = 需要重绘，黑色 / 透明 = 保留」，
// 与 lib/inpaint.mjs 的内部约定一致；羽化由服务端统一处理，前端只画硬边蒙版。

const TINT = "#ff4c4c";
const MASK_MIN_ALPHA = 8; // 判定「有内容」时忽略抗锯齿留下的极低 alpha 像素

function clampSize(value) {
  const n = Math.round(Number(value) || 0);
  return Math.max(1, Math.min(12000, n));
}

export class InpaintMask {
  constructor(width, height) {
    this.width = 1;
    this.height = 1;
    this._strokes = [];
    this._active = null;
    this._contentKnown = true;
    this._contentCached = false;
    this._canvas = document.createElement("canvas");
    this._ctx = this._canvas.getContext("2d", { willReadFrequently: true });
    this.resize(width, height);
  }

  get strokeCount() {
    return this._strokes.length;
  }

  get canUndo() {
    return this._strokes.length > 0;
  }

  /** 重置画布尺寸并清空全部笔画（导入新图、画布尺寸变化时调用） */
  resize(width, height) {
    this.width = clampSize(width);
    this.height = clampSize(height);
    this._canvas.width = this.width;
    this._canvas.height = this.height;
    this._strokes = [];
    this._active = null;
    this._contentKnown = true;
    this._contentCached = false;
    this._clearBuffer();
  }

  _clearBuffer() {
    this._ctx.clearRect(0, 0, this.width, this.height);
  }

  _applyStyle(erase) {
    const ctx = this._ctx;
    ctx.globalCompositeOperation = erase ? "destination-out" : "source-over";
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#ffffff";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  }

  _drawDot(point, stroke) {
    const ctx = this._ctx;
    ctx.save();
    this._applyStyle(stroke.erase);
    ctx.beginPath();
    ctx.arc(point.x, point.y, Math.max(0.5, stroke.size / 2), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  _drawSegment(from, to, stroke) {
    const ctx = this._ctx;
    ctx.save();
    this._applyStyle(stroke.erase);
    ctx.lineWidth = stroke.size;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  }

  _redrawAll() {
    this._clearBuffer();
    for (const stroke of this._strokes) {
      const points = stroke.points;
      if (!points.length) continue;
      if (points.length === 1) {
        this._drawDot(points[0], stroke);
        continue;
      }
      const ctx = this._ctx;
      ctx.save();
      this._applyStyle(stroke.erase);
      ctx.lineWidth = stroke.size;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  /**
   * 开始一笔（画布像素坐标）。
   * @param {{x:number,y:number,size:number,erase?:boolean}} input
   */
  beginStroke({ x, y, size, erase = false } = {}) {
    const px = Number(x);
    const py = Number(y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    if (this._active) this.endStroke();
    const stroke = {
      erase: Boolean(erase),
      size: Math.max(1, Math.min(1000, Number(size) || 1)),
      points: [{ x: px, y: py }],
    };
    this._strokes.push(stroke);
    this._active = stroke;
    this._drawDot(stroke.points[0], stroke);
    if (stroke.erase) {
      if (!(this._contentKnown && !this._contentCached)) this._contentKnown = false;
    } else {
      this._contentKnown = true;
      this._contentCached = true;
    }
  }

  /** 追加一笔中的采样点（画布像素坐标） */
  extendStroke({ x, y } = {}) {
    const stroke = this._active;
    if (!stroke) return;
    const px = Number(x);
    const py = Number(y);
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    const last = stroke.points[stroke.points.length - 1];
    const distance = Math.hypot(px - last.x, py - last.y);
    // 过滤过密的采样点，减少笔画数组与重绘开销
    if (distance < Math.max(0.5, stroke.size * 0.04)) return;
    this._drawSegment(last, { x: px, y: py }, stroke);
    stroke.points.push({ x: px, y: py });
  }

  endStroke() {
    if (!this._active) return;
    this._active = null;
  }

  /** 撤销最后一笔，返回是否发生了撤销 */
  undoStroke() {
    this._active = null;
    if (!this._strokes.length) return false;
    this._strokes.pop();
    this._contentKnown = false;
    this._redrawAll();
    return true;
  }

  clear() {
    this._strokes = [];
    this._active = null;
    this._contentKnown = true;
    this._contentCached = false;
    this._clearBuffer();
  }

  /** 蒙版上是否存在需要重绘的区域 */
  hasContent() {
    if (this._contentKnown) return this._contentCached;
    const { data } = this._ctx.getImageData(0, 0, this.width, this.height);
    let found = false;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > MASK_MIN_ALPHA) {
        found = true;
        break;
      }
    }
    this._contentKnown = true;
    this._contentCached = found;
    return found;
  }

  /**
   * 把蒙版渲染成半透明高亮叠加层（红色 = 重绘区域），由调用方叠加在预览画布上。
   * 目标 canvas 的尺寸会自动同步为蒙版尺寸。
   * @param {HTMLCanvasElement|null} target
   */
  renderOverlay(target) {
    if (!target) return;
    if (target.width !== this.width) target.width = this.width;
    if (target.height !== this.height) target.height = this.height;
    const ctx = target.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.drawImage(this._canvas, 0, 0);
    // 只保留已有蒙版的 alpha，把白色笔画替换为高亮色
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = TINT;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.restore();
  }

  /**
   * 导出与画布同尺寸的 PNG 蒙版 dataURL：不透明黑底 + 白色重绘区域，
   * 避免透明通道在不同服务商/图像库下被不同解释。
   */
  toDataURL() {
    const out = document.createElement("canvas");
    out.width = this.width;
    out.height = this.height;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.drawImage(this._canvas, 0, 0);
    return out.toDataURL("image/png");
  }
}

export function createInpaintMask(width, height) {
  return new InpaintMask(width, height);
}
