import { z } from 'zod';

export const MIN_PASSWORD_LEN = 6;
export const MAX_PASSWORD_LEN = 128;

export const UsernameSchema = z
    .string()
    .trim()
    .min(2, '用户名长度需在 2–32 位之间')
    .max(32, '用户名长度需在 2–32 位之间')
    .regex(
        /^[a-zA-Z0-9_\u4e00-\u9fa5.-]+$/,
        '用户名只能包含字母、数字、下划线、点、横线或中文'
    )
    .refine((val) => !val.includes('@'), '用户名不能包含 @ 符号');

export const PasswordSchema = z
    .string()
    .min(MIN_PASSWORD_LEN, `密码长度需在 ${MIN_PASSWORD_LEN}–${MAX_PASSWORD_LEN} 位之间`)
    .max(MAX_PASSWORD_LEN, `密码长度需在 ${MIN_PASSWORD_LEN}–${MAX_PASSWORD_LEN} 位之间`);

export const SignupSchema = z.object({
    username: z.string().optional(),
    email: z.string().optional(),
    password: z.string(),
});

export const LoginSchema = z.object({
    username: z.string().optional(),
    email: z.string().optional(),
    password: z.string(),
});

export const ChangePasswordSchema = z.object({
    oldPassword: z.string().min(1, '请填写原密码和新密码').max(MAX_PASSWORD_LEN),
    newPassword: PasswordSchema,
});

export const DeleteAccountSchema = z.object({
    password: z.string().min(1, '请输入密码确认注销').max(MAX_PASSWORD_LEN),
});

export const AdminCreateUserSchema = z.object({
    username: z.string().optional(),
    email: z.string().optional(),
    password: PasswordSchema,
});

export const AdminResetPasswordSchema = z.object({
    userId: z.string().min(1),
    newPassword: PasswordSchema,
});

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const COLOR_PALETTE_IDS = [
    'default',
    'indigo',
    'ocean',
    'forest',
    'parchment',
    'amber',
    'rose',
    'violet',
    'terracotta',
    'graphite',
] as const;
export type ColorPaletteId = (typeof COLOR_PALETTE_IDS)[number];

export const QUIZ_FONT_SIZES = ['sm', 'base', 'md', 'lg', 'xl'] as const;
export type QuizFontSize = (typeof QUIZ_FONT_SIZES)[number];

export const UserUiPrefsSchema = z.object({
    theme: z.enum(THEME_MODES).optional(),
    palette: z.enum(COLOR_PALETTE_IDS).optional(),
    quizFontSize: z.enum(QUIZ_FONT_SIZES).optional(),
    updatedAt: z.number().int().nonnegative().optional(),
});
export type UserUiPrefs = z.infer<typeof UserUiPrefsSchema>;

export const UpdateUiPrefsSchema = z
    .object({
        theme: z.enum(THEME_MODES).optional(),
        palette: z.enum(COLOR_PALETTE_IDS).optional(),
        quizFontSize: z.enum(QUIZ_FONT_SIZES).optional(),
    })
    .refine(
        (v) =>
            v.theme !== undefined || v.palette !== undefined || v.quizFontSize !== undefined,
        '至少提供一项偏好设置'
    );
export type UpdateUiPrefsInput = z.infer<typeof UpdateUiPrefsSchema>;

export function normalizeUserUiPrefs(raw: unknown): UserUiPrefs {
    if (!raw || typeof raw !== 'object') return {};
    const obj = raw as Record<string, unknown>;
    const out: UserUiPrefs = {};
    if (typeof obj.theme === 'string' && (THEME_MODES as readonly string[]).includes(obj.theme)) {
        out.theme = obj.theme as ThemeMode;
    }
    if (
        typeof obj.palette === 'string' &&
        (COLOR_PALETTE_IDS as readonly string[]).includes(obj.palette)
    ) {
        out.palette = obj.palette as ColorPaletteId;
    }
    if (
        typeof obj.quizFontSize === 'string' &&
        (QUIZ_FONT_SIZES as readonly string[]).includes(obj.quizFontSize)
    ) {
        out.quizFontSize = obj.quizFontSize as QuizFontSize;
    }
    if (typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0) {
        out.updatedAt = Math.floor(obj.updatedAt);
    }
    return out;
}
