// 模板动态字段的前端辅助：默认值、取值归一化与必填/范围校验（与服务端 resolveTemplate 规则保持一致）。

export const TEMPLATE_TEXT_MAX = { text: 200, textarea: 1000 };

export function templateFieldDefault(field) {
  if (!field) return '';
  if (field.type === 'toggle') return Boolean(field.default);
  if (field.type === 'slider') {
    const n = Number(field.default);
    const min = Number(field.min);
    return Number.isFinite(n) ? n : Number.isFinite(min) ? min : 0;
  }
  if (field.type === 'select') {
    const options = Array.isArray(field.options) ? field.options : [];
    const value = String(field.default ?? options[0] ?? '');
    return options.includes(value) ? value : options[0] || '';
  }
  return String(field.default ?? '');
}

/** 仅生成默认值（用于切换模板时初始化字段） */
export function defaultTemplateValues(fields) {
  const out = {};
  for (const field of fields || []) out[field.key] = templateFieldDefault(field);
  return out;
}

/** 合并并归一一组已保存的字段值：缺省或非法时回退默认值，未知键丢弃 */
export function normalizeTemplateValues(fields, raw = {}) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const field of fields || []) {
    const provided = Object.prototype.hasOwnProperty.call(input, field.key);
    let value = provided ? input[field.key] : templateFieldDefault(field);
    if (field.type === 'text' || field.type === 'textarea') {
      value = String(value ?? '').slice(0, TEMPLATE_TEXT_MAX[field.type]);
    } else if (field.type === 'select') {
      const options = Array.isArray(field.options) ? field.options : [];
      const text = String(value ?? '').trim();
      if (text && options.includes(text)) value = text;
      else value = field.required ? templateFieldDefault(field) : '';
    } else if (field.type === 'slider') {
      const n = Number(value);
      const min = Number(field.min);
      const max = Number(field.max);
      if (Number.isFinite(n)) value = Math.min(max, Math.max(min, n));
      else value = templateFieldDefault(field);
    } else if (field.type === 'toggle') {
      value = value === true || value === 'true' || value === 1 || value === '1';
    } else {
      value = String(value ?? '');
    }
    out[field.key] = value;
  }
  return out;
}

/** 返回第一个字段校验错误（中文）；全部通过返回空字符串 */
export function validateTemplateFields(fields, values) {
  const input = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  for (const field of fields || []) {
    const label = field.label || field.key;
    const raw = Object.prototype.hasOwnProperty.call(input, field.key) ? input[field.key] : undefined;
    if (field.type === 'text' || field.type === 'textarea') {
      const max = TEMPLATE_TEXT_MAX[field.type];
      const value = raw === undefined || raw === null ? '' : String(raw).trim();
      if (field.required && !value) return `请填写「${label}」`;
      if (value.length > max) return `「${label}」不能超过 ${max} 个字符`;
    } else if (field.type === 'select') {
      const value = raw === undefined || raw === null ? '' : String(raw).trim();
      if (!value) {
        if (field.required) return `请选择「${label}」`;
      } else if (!(Array.isArray(field.options) ? field.options : []).includes(value)) {
        return `「${label}」的取值不在可选项中`;
      }
    } else if (field.type === 'slider') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < Number(field.min) || n > Number(field.max)) {
        return `「${label}」需在 ${field.min}–${field.max} 之间`;
      }
    }
  }
  return '';
}

/** 模板正文是否包含 {{prompt}} 占位：含占位时主描述会填入该位置，否则追加在末尾 */
export function templateHasPromptSlot(template) {
  return /\{\{\s*prompt\s*\}\}/i.test(String(template?.prompt || ''));
}

/** 选中模板后是否必须填写主描述（含 {{prompt}} 占位，或模板正文为空时） */
export function templateNeedsPrompt(template) {
  if (!template) return false;
  if (templateHasPromptSlot(template)) return true;
  return !String(template.prompt || '').trim();
}
