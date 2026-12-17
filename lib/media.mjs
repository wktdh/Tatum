// 通用工具：比例映射、dataURL 转换、sleep

export const RATIOS = {
  '1:1': [1024, 1024],
  '4:3': [1152, 864],
  '3:4': [864, 1152],
  '16:9': [1280, 720],
  '9:16': [720, 1280],
  '21:9': [1344, 576],
  '3:2': [1200, 800],
  '2:3': [800, 1200],
};

// 方舟推荐的 2K 级尺寸（Seedream 4.0 对分辨率有下限要求）
export const RATIOS_2K = {
  '1:1': '2048x2048',
  '4:3': '2304x1728',
  '3:4': '1728x2304',
  '16:9': '2560x1440',
  '9:16': '1440x2560',
  '21:9': '2688x1152',
  '3:2': '2496x1664',
  '2:3': '1664x2496',
};

// OpenAI gpt-image-1 支持的固定尺寸
export const RATIOS_OPENAI = {
  '1:1': '1024x1024',
  '4:3': '1536x1024',
  '3:2': '1536x1024',
  '16:9': '1536x1024',
  '3:4': '1024x1536',
  '2:3': '1024x1536',
  '9:16': '1024x1536',
  '21:9': '1536x1024',
};

export function ratioSize(ratio, table = RATIOS) {
  return table[ratio] || table['1:1'];
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function splitDataUrl(dataUrl) {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl || '');
  if (!match) return null;
  return { mime: match[1], base64: match[2] };
}

export async function urlToDataUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载生成结果失败：HTTP ${res.status}`);
  const mime = res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream';
  const buffer = Buffer.from(await res.arrayBuffer());
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

export function dataUrlToBlob(dataUrl) {
  const parts = splitDataUrl(dataUrl);
  if (!parts) throw new Error('图片数据格式无法识别');
  return new Blob([Buffer.from(parts.base64, 'base64')], { type: parts.mime });
}

/* ------------------------------------------------------------
   图片尺寸：直接解析文件头，不依赖图像库
   ------------------------------------------------------------ */

/**
 * 从二进制头部读出宽高（PNG / JPEG / WebP / GIF）
 * @returns {{width:number,height:number}|null}
 */
export function readImageSize(buffer) {
  if (!buffer || buffer.length < 24) return null;

  // PNG：8 字节签名 + 4 长度 + 4 类型("IHDR") + 宽高
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }

  // GIF
  if (buffer.toString('latin1', 0, 3) === 'GIF') {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }

  // WebP：RIFF....WEBP + 子格式
  if (buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') {
    const fmt = buffer.toString('latin1', 12, 16);
    if (fmt === 'VP8X') {
      return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
    }
    if (fmt === 'VP8 ') {
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
    }
    if (fmt === 'VP8L') {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    return null;
  }

  // JPEG：扫描 SOFn 段
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buffer.length) {
      if (buffer[off] !== 0xff) {
        off++;
        continue;
      }
      const marker = buffer[off + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        off += 2;
        continue;
      }
      const len = buffer.readUInt16BE(off + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
      if (isSof) {
        return { height: buffer.readUInt16BE(off + 5), width: buffer.readUInt16BE(off + 7) };
      }
      off += 2 + len;
    }
  }

  return null;
}

/** dataURL → 尺寸（支持 SVG 文本里的 width/height） */
export function dimsFromDataUrl(dataUrl) {
  const parts = splitDataUrl(dataUrl);
  if (!parts) return null;
  if (parts.mime === 'image/svg+xml') {
    const text = Buffer.from(parts.base64, 'base64').toString('utf8').slice(0, 2000);
    const m = /width="(\d+(?:\.\d+)?)"[^>]*height="(\d+(?:\.\d+)?)"/i.exec(text);
    return m ? { width: Math.round(Number(m[1])), height: Math.round(Number(m[2])) } : null;
  }
  return readImageSize(Buffer.from(parts.base64, 'base64'));
}

/**
 * 按比例缩放到目标区间，保持宽高比不变（用于「原图尺寸」）
 * @param {{width:number,height:number}} dims
 */
export function fitSize(dims, { minSide = 512, maxSide = 4096, step = 8 } = {}) {
  const w = Math.max(1, Math.round(Number(dims?.width) || 0));
  const h = Math.max(1, Math.round(Number(dims?.height) || 0));
  if (!w || !h) return null;
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  let scale = 1;
  if (short * scale < minSide) scale = minSide / short;
  if (long * scale > maxSide) scale = maxSide / long;
  const snap = (v) => Math.max(step, Math.round((v * scale) / step) * step);
  return { width: snap(w), height: snap(h) };
}

/** OpenAI gpt-image-1 只有三档固定尺寸，取比例最接近的一档 */
export function nearestOpenAISize(dims) {
  const target = (Number(dims?.width) || 1) / (Number(dims?.height) || 1);
  const options = ['1024x1024', '1536x1024', '1024x1536'];
  let best = options[0];
  let bestDiff = Infinity;
  for (const size of options) {
    const [w, h] = size.split('x').map(Number);
    const diff = Math.abs(Math.log(target / (w / h)));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = size;
    }
  }
  return best;
}
