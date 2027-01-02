import {
  COLOR_PALETTE_IDS,
  QUIZ_FONT_SIZES,
  type ColorPaletteId,
  type QuizFontSize,
} from '@qs/shared';

export interface PaletteSwatchPreview {
  canvas: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  text: string;
  accent: string;
  accentSoft: string;
  accentFg: string;
  metaThemeColor: string;
}

export interface ColorPaletteMeta {
  id: ColorPaletteId;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  light: PaletteSwatchPreview;
  dark: PaletteSwatchPreview;
  /** Optional Science Lab preview override when palette === 'default'. */
  labLight?: PaletteSwatchPreview;
  labDark?: PaletteSwatchPreview;
}

export const COLOR_PALETTES: readonly ColorPaletteMeta[] = [
  {
    id: 'default',
    nameZh: '青瓷默认',
    nameEn: 'Classic Teal',
    descZh: '经典青瓷 / 精练靛蓝',
    descEn: 'Classic teal / Lab indigo',
    light: {
      canvas: '#F7F6F2',
      surface: '#FFFFFF',
      surfaceMuted: '#F0EFE9',
      border: '#E5E2DA',
      text: '#18181B',
      accent: '#0F766E',
      accentSoft: '#E6F4F1',
      accentFg: '#FFFFFF',
      metaThemeColor: '#0F766E',
    },
    dark: {
      canvas: '#0E1116',
      surface: '#161B22',
      surfaceMuted: '#1E242E',
      border: '#27303F',
      text: '#F1F5F9',
      accent: '#14B8A6',
      accentSoft: '#163135',
      accentFg: '#042F2E',
      metaThemeColor: '#0E1116',
    },
    labLight: {
      canvas: '#F7F6F2',
      surface: '#FFFFFF',
      surfaceMuted: '#F0EFE9',
      border: '#E5E2DA',
      text: '#18181B',
      accent: '#4F46E5',
      accentSoft: '#EEF2FF',
      accentFg: '#FFFFFF',
      metaThemeColor: '#4F46E5',
    },
    labDark: {
      canvas: '#0E1116',
      surface: '#161B22',
      surfaceMuted: '#1E242E',
      border: '#27303F',
      text: '#F1F5F9',
      accent: '#818CF8',
      accentSoft: '#272E44',
      accentFg: '#0F172A',
      metaThemeColor: '#0E1116',
    },
  },
  {
    id: 'indigo',
    nameZh: '靛蓝星夜',
    nameEn: 'Starlight Indigo',
    descZh: '沉静学研蓝紫',
    descEn: 'Calm scholarly indigo',
    light: {
      canvas: '#F5F6FA',
      surface: '#FFFFFF',
      surfaceMuted: '#ECEDF7',
      border: '#DFE2F0',
      text: '#171825',
      accent: '#4338CA',
      accentSoft: '#E8EBFF',
      accentFg: '#FFFFFF',
      metaThemeColor: '#4338CA',
    },
    dark: {
      canvas: '#0D101B',
      surface: '#141929',
      surfaceMuted: '#1C2338',
      border: '#28314D',
      text: '#EFF2FA',
      accent: '#818CF8',
      accentSoft: '#232A4A',
      accentFg: '#0D101B',
      metaThemeColor: '#0D101B',
    },
  },
  {
    id: 'ocean',
    nameZh: '晴空海蓝',
    nameEn: 'Cerulean Ocean',
    descZh: '清澈通透海蓝',
    descEn: 'Crisp airy cerulean',
    light: {
      canvas: '#F3F7FA',
      surface: '#FFFFFF',
      surfaceMuted: '#E8F0F6',
      border: '#D7E4EE',
      text: '#141D26',
      accent: '#0369A1',
      accentSoft: '#E2F2FC',
      accentFg: '#FFFFFF',
      metaThemeColor: '#0369A1',
    },
    dark: {
      canvas: '#0B1219',
      surface: '#121C26',
      surfaceMuted: '#1A2735',
      border: '#253749',
      text: '#EEF5FB',
      accent: '#38BDF8',
      accentSoft: '#133145',
      accentFg: '#082032',
      metaThemeColor: '#0B1219',
    },
  },
  {
    id: 'forest',
    nameZh: '松针森绿',
    nameEn: 'Pine Forest',
    descZh: '柔和松林护眼',
    descEn: 'Soft botanical pine',
    light: {
      canvas: '#F4F7F4',
      surface: '#FCFDFC',
      surfaceMuted: '#E9EFEA',
      border: '#D8E2D9',
      text: '#162019',
      accent: '#2D6A4F',
      accentSoft: '#E3F1E9',
      accentFg: '#FFFFFF',
      metaThemeColor: '#2D6A4F',
    },
    dark: {
      canvas: '#0D1410',
      surface: '#141E18',
      surfaceMuted: '#1C2921',
      border: '#283A2F',
      text: '#EEF5F0',
      accent: '#52B788',
      accentSoft: '#183426',
      accentFg: '#0A2116',
      metaThemeColor: '#0D1410',
    },
  },
  {
    id: 'parchment',
    nameZh: '暖杏羊皮',
    nameEn: 'Warm Parchment',
    descZh: '复古暖纸护眼',
    descEn: 'Eye-care warm paper',
    light: {
      canvas: '#F5EFE4',
      surface: '#FCF9F2',
      surfaceMuted: '#ECE3D3',
      border: '#DDD1BC',
      text: '#2B2319',
      accent: '#8C5A2B',
      accentSoft: '#EFE3D2',
      accentFg: '#FFFFFF',
      metaThemeColor: '#8C5A2B',
    },
    dark: {
      canvas: '#15120E',
      surface: '#1E1A14',
      surfaceMuted: '#28221B',
      border: '#3A3127',
      text: '#F5EFE6',
      accent: '#D9A066',
      accentSoft: '#3A2B1C',
      accentFg: '#1D150D',
      metaThemeColor: '#15120E',
    },
  },
  {
    id: 'amber',
    nameZh: '琥珀焦糖',
    nameEn: 'Amber Tea',
    descZh: '温润秋茶琥珀',
    descEn: 'Warm roasted amber',
    light: {
      canvas: '#FAF6EF',
      surface: '#FFFEFC',
      surfaceMuted: '#F2E9DB',
      border: '#E5D8C3',
      text: '#241C13',
      accent: '#B45309',
      accentSoft: '#FCEFD9',
      accentFg: '#FFFFFF',
      metaThemeColor: '#B45309',
    },
    dark: {
      canvas: '#14100C',
      surface: '#1D1711',
      surfaceMuted: '#271F17',
      border: '#392E22',
      text: '#FAF4EB',
      accent: '#F59E0B',
      accentSoft: '#3D2C11',
      accentFg: '#1F1304',
      metaThemeColor: '#14100C',
    },
  },
  {
    id: 'rose',
    nameZh: '樱雾玫瑰',
    nameEn: 'Mist Rose',
    descZh: '低饱和柔粉雾感',
    descEn: 'Refined dusty rose',
    light: {
      canvas: '#FAF5F7',
      surface: '#FFFFFF',
      surfaceMuted: '#F3E9ED',
      border: '#E7D8DF',
      text: '#24171D',
      accent: '#B53D68',
      accentSoft: '#FCE7EF',
      accentFg: '#FFFFFF',
      metaThemeColor: '#B53D68',
    },
    dark: {
      canvas: '#160F13',
      surface: '#20161C',
      surfaceMuted: '#2B1E26',
      border: '#3D2B36',
      text: '#FAF0F4',
      accent: '#F472B6',
      accentSoft: '#3E2030',
      accentFg: '#270D1B',
      metaThemeColor: '#160F13',
    },
  },
  {
    id: 'violet',
    nameZh: '暮紫薰衣',
    nameEn: 'Twilight Lavender',
    descZh: '优雅雾紫沉思',
    descEn: 'Serene mist violet',
    light: {
      canvas: '#F7F5FA',
      surface: '#FFFFFF',
      surfaceMuted: '#EFEAF6',
      border: '#E1D9EC',
      text: '#1E1826',
      accent: '#7C3AED',
      accentSoft: '#F0E8FF',
      accentFg: '#FFFFFF',
      metaThemeColor: '#7C3AED',
    },
    dark: {
      canvas: '#120F1A',
      surface: '#1A1626',
      surfaceMuted: '#241E34',
      border: '#342C4A',
      text: '#F4F1FA',
      accent: '#A78BFA',
      accentSoft: '#2E2548',
      accentFg: '#160E2A',
      metaThemeColor: '#120F1A',
    },
  },
  {
    id: 'terracotta',
    nameZh: '朱砂陶红',
    nameEn: 'Warm Terracotta',
    descZh: '沉稳赤陶暖韵',
    descEn: 'Earthy clay vermilion',
    light: {
      canvas: '#FAF5F3',
      surface: '#FFFDFC',
      surfaceMuted: '#F2E8E4',
      border: '#E6D7D0',
      text: '#261A17',
      accent: '#C04A34',
      accentSoft: '#FCEAE5',
      accentFg: '#FFFFFF',
      metaThemeColor: '#C04A34',
    },
    dark: {
      canvas: '#16100F',
      surface: '#201715',
      surfaceMuted: '#2B1F1C',
      border: '#3D2D29',
      text: '#FAF2F0',
      accent: '#F07C65',
      accentSoft: '#3F241F',
      accentFg: '#240F0B',
      metaThemeColor: '#16100F',
    },
  },
  {
    id: 'graphite',
    nameZh: '极简石墨',
    nameEn: 'Minimal Graphite',
    descZh: '纯净黑白高专注',
    descEn: 'Pure monochrome focus',
    light: {
      canvas: '#F5F5F5',
      surface: '#FFFFFF',
      surfaceMuted: '#EBEBEB',
      border: '#DCDCDC',
      text: '#141416',
      accent: '#27272A',
      accentSoft: '#E8E8EC',
      accentFg: '#FFFFFF',
      metaThemeColor: '#27272A',
    },
    dark: {
      canvas: '#0D0D0F',
      surface: '#16161A',
      surfaceMuted: '#202026',
      border: '#2E2E36',
      text: '#F4F4F6',
      accent: '#E4E4E7',
      accentSoft: '#2C2C32',
      accentFg: '#111114',
      metaThemeColor: '#0D0D0F',
    },
  },
];

export const COLOR_PALETTE_MAP: Record<ColorPaletteId, ColorPaletteMeta> = COLOR_PALETTES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<ColorPaletteId, ColorPaletteMeta>,
);

export function isValidColorPalette(value: unknown): value is ColorPaletteId {
  return typeof value === 'string' && (COLOR_PALETTE_IDS as readonly string[]).includes(value);
}

export function getPaletteSwatch(
  id: ColorPaletteId,
  isDark: boolean,
  isLabContext = false,
): PaletteSwatchPreview {
  const meta = COLOR_PALETTE_MAP[id] || COLOR_PALETTE_MAP.default;
  if (id === 'default' && isLabContext) {
    if (isDark && meta.labDark) return meta.labDark;
    if (!isDark && meta.labLight) return meta.labLight;
  }
  return isDark ? meta.dark : meta.light;
}

export interface QuizFontTierMeta {
  id: QuizFontSize;
  labelZh: string;
  labelEn: string;
  scaleLabel: string;
}

export const QUIZ_FONT_TIERS: readonly QuizFontTierMeta[] = [
  { id: 'sm', labelZh: '偏小', labelEn: 'Compact', scaleLabel: '90%' },
  { id: 'base', labelZh: '标准', labelEn: 'Standard', scaleLabel: '100%' },
  { id: 'md', labelZh: '舒适', labelEn: 'Comfort', scaleLabel: '112%' },
  { id: 'lg', labelZh: '偏大', labelEn: 'Large', scaleLabel: '125%' },
  { id: 'xl', labelZh: '超大', labelEn: 'XL', scaleLabel: '138%' },
];

export const QUIZ_FONT_TIER_MAP: Record<QuizFontSize, QuizFontTierMeta> = QUIZ_FONT_TIERS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<QuizFontSize, QuizFontTierMeta>,
);

export function isValidQuizFontSize(value: unknown): value is QuizFontSize {
  return typeof value === 'string' && (QUIZ_FONT_SIZES as readonly string[]).includes(value);
}

export function stepQuizFontSize(current: QuizFontSize, delta: -1 | 1): QuizFontSize {
  const idx = QUIZ_FONT_SIZES.indexOf(current);
  const safeIdx = idx === -1 ? 1 : idx;
  const nextIdx = Math.max(0, Math.min(QUIZ_FONT_SIZES.length - 1, safeIdx + delta));
  return QUIZ_FONT_SIZES[nextIdx];
}
