// 画面风格预设：id 用于前后端通信，prompt 会追加到用户提示词之后。
// 放在服务端是为了「界面选中什么、请求里就是什么」，避免两边各存一份提示词。

export const STYLES = [
  { id: 'none', label: '保持原样', prompt: '' },
  { id: 'watercolor', label: '水彩', prompt: '水彩画风格，柔和晕染的边缘，纸张纤维纹理' },
  { id: 'anime', label: '日系动漫', prompt: '日系动漫插画风格，干净利落的线条，明快通透的配色' },
  { id: 'oil', label: '油画', prompt: '油画质感，可见的笔触与厚涂肌理，浓郁饱满的色彩' },
  { id: 'ink', label: '水墨', prompt: '中国水墨风格，墨色浓淡分明，大面积留白，宣纸质感' },
  { id: 'film', label: '胶片摄影', prompt: '35mm 胶片摄影质感，细腻颗粒，轻微色偏，真实自然的光影' },
  { id: 'cyberpunk', label: '赛博朋克', prompt: '赛博朋克风格，霓虹光效，青橙冷暖对比，湿润反光的地面' },
  { id: 'render3d', label: '3D 渲染', prompt: '3D 渲染质感，柔和全局光照，细腻材质与次表面散射' },
  { id: 'lineart', label: '极简线描', prompt: '极简线描插画，单一墨线勾勒，大量留白，无渐变' },
  { id: 'pixel', label: '像素风', prompt: '像素艺术风格，有限色板，硬边色块，复古游戏感' },
  { id: 'realphoto', label: '写实摄影', prompt: '写实摄影风格，真实自然的光线，细腻的皮肤与材质细节，浅景深' },
  { id: 'portrait', label: '商业人像', prompt: '商业人像摄影，棚拍柔光，干净背景，精致五官与服装质感，面部微反差' },
  { id: 'documentary', label: '纪实街拍', prompt: '纪实街拍风格，自然环境光，真实生活气息，轻微胶片颗粒，抓拍感' },
  { id: 'guofeng', label: '古风', prompt: '国风古风插画，东方美学，精致传统服饰与纹样，淡雅配色，工笔细节' },
  { id: 'guochao', label: '国潮插画', prompt: '国潮插画风格，高饱和撞色，传统纹样与现代图形结合，强烈装饰性线条' },
  { id: 'ukiyoe', label: '浮世绘', prompt: '日本浮世绘风格，木版画线条，平涂色块，和风纹样与波浪云纹装饰' },
  { id: 'comic', label: '美式漫画', prompt: '美式漫画风格，粗黑描边，硬朗阴影与网点，高对比英雄感配色' },
  { id: 'retroanime', label: '复古赛璐璐', prompt: '90 年代复古赛璐璐动画风格，手绘描线，柔和渐变，轻微胶片噪点与怀旧色调' },
  { id: 'flat', label: '平面插画', prompt: '扁平矢量插画风格，简洁几何形状，纯色块，少量柔和阴影，现代设计感' },
  { id: 'storybook', label: '童趣绘本', prompt: '儿童绘本插画风格，温暖柔和的色彩，手绘质感，圆润可爱的造型' },
  { id: 'sketch', label: '铅笔素描', prompt: '铅笔素描风格，清晰的排线与明暗层次，纸张纹理，黑白灰调' },
  { id: 'penline', label: '钢笔淡彩', prompt: '钢笔淡彩插画，细密墨线勾勒，清透水彩晕染，留白通透' },
  { id: 'woodcut', label: '木刻版画', prompt: '木刻版画风格，粗犷刀刻线条，强黑白对比，有限套色，手工印刷肌理' },
  { id: 'clay', label: '黏土手办', prompt: '黏土手办质感，圆润造型，柔软磨砂材质，棚拍柔和光影，微距景深' },
  { id: 'blindbox', label: '盲盒潮玩', prompt: '盲盒潮玩手办风格，Q版比例，光滑塑料与哑光材质，干净纯色背景，柔和棚拍光' },
  { id: 'lowpoly', label: '低多边形', prompt: '低多边形 3D 风格，几何切面分明，简洁色块，柔和渐变光照' },
  { id: 'isometric', label: '等距微缩', prompt: '等距视角微缩场景，精致小巧的模型感，柔和全局光，干净背景' },
  { id: 'golden3d', label: '金色奢华 3D', prompt: '奢华 3D 渲染，金属金与宝石点缀，细腻高光与环境反射，高级棚拍质感' },
  { id: 'fantasy', label: '奇幻史诗', prompt: '奇幻史诗概念艺术，宏大氛围，戏剧化体积光，丰富幻想服装与道具细节' },
  { id: 'darkfantasy', label: '暗黑哥特', prompt: '暗黑哥特风格，阴郁冷色调，高对比逆光，破败材质与神秘氛围' },
  { id: 'scifi', label: '科幻概念', prompt: '科幻概念设计，未来感装备与建筑，冷色调金属质感，体积光与薄雾' },
  { id: 'steampunk', label: '蒸汽朋克', prompt: '蒸汽朋克风格，黄铜齿轮与皮革材质，复古机械结构，暖黄色光效' },
  { id: 'vaporwave', label: '蒸汽波', prompt: '蒸汽波复古未来主义，粉紫青渐变，网格地平线，霓虹光晕与复古电子感' },
  { id: 'popart', label: '波普艺术', prompt: '波普艺术风格，高饱和撞色，粗描边与网点，强烈平面装饰感' },
  { id: 'impressionism', label: '印象', prompt: '印象派油画风格，松散灵动的笔触，光影斑驳，明亮温暖的色彩' },
  { id: 'papercut', label: '剪纸风格', prompt: '中国剪纸风格，层叠镂空纹样，红金配色，平面装饰感与剪纸肌理' },
  { id: 'porcelain', label: '青花瓷', prompt: '青花瓷装饰风格，白底靛蓝纹样，釉面光泽，精致传统纹饰' },
  { id: 'embroidery', label: '刺绣质感', prompt: '精致刺绣质感，细密丝线针脚，织物纹理，柔和光泽，立体层次' },
  { id: 'stainedglass', label: '彩色玻璃', prompt: '教堂彩色玻璃风格，黑色铅条分隔，透光宝石色块，庄重神圣光影' },
  { id: 'glitch', label: '故障艺术', prompt: '故障艺术风格，RGB 色散错位，扫描线与数字噪点，霓虹高对比' },
  { id: 'chrome', label: '液态金属', prompt: 'Y2K 液态金属质感，高反射镜面铬合金，柔和渐变环境光，流动的未来感造型' },
  { id: 'neoncity', label: '霓虹夜景', prompt: '霓虹夜景风格，强烈粉蓝光效，湿润街道反光，电影感构图与光晕' },
  { id: 'poster', label: '复古海报', prompt: '复古招贴画风格，有限复古色板，简洁大色块与装饰边框，做旧印刷质感' },
  { id: 'minitoy', label: '玩具模型', prompt: '塑料玩具模型风格，精致涂装，圆润比例，棚拍柔光，浅景深微距' },
  { id: 'cartoon', label: '卡通', prompt: '卡通插画风格，圆润夸张的造型，简洁明快的色块，清晰流畅的轮廓线，活泼可爱' },
  { id: 'classical', label: '古典', prompt: '古典主义油画风格，庄重典雅的构图，柔和细腻的明暗过渡，写实造型与博物馆藏画质感' },
  { id: 'abstract', label: '抽象', prompt: '抽象艺术风格，非具象的几何色块与线条构成，大胆的色彩对比，富有节奏感与想象空间' },
  { id: 'pendraw', label: '钢笔画', prompt: '钢笔画风格，黑色墨水线条，细密排线塑造明暗与质感，干净利落，黑白对比鲜明' },
];

export const STYLE_IDS = STYLES.map((s) => s.id);

export function findStyle(id) {
  return STYLES.find((s) => s.id === id) || STYLES[0];
}

/** 把风格描述拼到用户提示词后面，不覆盖原文 */
export function applyStyle(prompt, styleId) {
  const style = findStyle(styleId);
  const text = String(prompt || '').trim();
  if (!style.prompt) return text;
  return text ? `${text}，${style.prompt}` : style.prompt;
}

// 常见模型 ID，作为界面里的候选值（允许自由填写覆盖）
export const MODEL_PRESETS = {
  ark: {
    image: [
      { id: 'doubao-seedream-4-0-250828', label: 'Seedream 4.0 · 支持组图与参考图' },
      { id: 'doubao-seedream-3-0-t2i-250415', label: 'Seedream 3.0 · 纯文生图' },
      { id: 'doubao-seededit-3-0-i2i-250628', label: 'SeedEdit 3.0 · 图像编辑' },
    ],
    video: [
      { id: 'doubao-seedance-2-0-260128', label: 'Seedance 2.0 · 推荐' },
      { id: 'doubao-seedance-1-0-pro-250528', label: 'Seedance 1.0 Pro' },
      { id: 'doubao-seedance-1-0-lite-t2v-250428', label: 'Seedance 1.0 Lite · 文生视频' },
      { id: 'doubao-seedance-1-0-lite-i2v-250428', label: 'Seedance 1.0 Lite · 图生视频' },
    ],
  },
  openai: {
    image: [
      { id: 'gpt-image-1', label: 'gpt-image-1 · 支持图像编辑' },
      { id: 'dall-e-3', label: 'dall-e-3 · 仅文生图' },
    ],
    video: [],
  },
  mock: { image: [], video: [] },
};
