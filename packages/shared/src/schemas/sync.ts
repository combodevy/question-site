import { z } from 'zod';
import { MediaItemSchema, QuestionTypeSchema, isSafeKey } from './question.js';

export const HistoryEntrySchema = z.object({
    rid: z.string().min(1).max(200),
    id: z.string().min(1).max(200),
    r: z.boolean(),
    t: z.number().finite().min(0).max(8.64e15),
    d: z.number().nonnegative().optional(),
    capped: z.boolean().optional(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const UpsertQuestionDataSchema = z.object({
    id: z.string().min(1).max(200),
    type: QuestionTypeSchema,
    q: z.string().max(20000),
    o: z.array(z.string().max(10000)).max(26).default([]),
    a: z.string().max(20000),
    sub: z.string().min(1).max(200),
    chap: z.string().min(1).max(200),
    d: z.string().max(30000).default(''),
    media: z.array(MediaItemSchema).max(50).optional(),
    psg: z.string().max(60000).optional(),
    _editedAt: z.number().finite().optional(),
    selfCheck: z.boolean().optional(),
});

const EnglishAnswersRecordSchema = z
    .record(z.string().min(1).max(64), z.string().max(2000))
    .refine(
        (rec) => {
            const keys = Object.keys(rec);
            return keys.length <= 500 && keys.every((k) => isSafeKey(k));
        },
        '英语真题答案字段数量或键名不合法'
    );

const EnglishResultRecordSchema = z
    .record(z.string().min(1).max(64), z.unknown())
    .refine((rec) => {
        try {
            const keys = Object.keys(rec);
            return keys.length <= 100 && keys.every((k) => isSafeKey(k)) && JSON.stringify(rec).length <= 200_000;
        } catch {
            return false;
        }
    }, '英语真题评分结果键名不合法或体积超限');

export const SyncMutationSchema = z.discriminatedUnion('op', [
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('upsert_question'),
        baseVersion: z.number().int().nonnegative().optional(),
        question: UpsertQuestionDataSchema,
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('delete_question'),
        questionId: z.string().min(1).max(200),
        reason: z.string().max(100).optional(),
        deletedBy: z.string().max(50).optional(),
        deletedAt: z.number().finite().min(0).max(8.64e15).optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('restore_question'),
        questionId: z.string().min(1).max(200),
        sub: z.string().min(1).max(200).optional(),
        chap: z.string().min(1).max(200).optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('destroy_question'),
        questionId: z.string().min(1).max(200),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('empty_trash'),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('append_history'),
        entries: z.array(HistoryEntrySchema).max(2000),
        lastPracticeTime: z.number().finite().min(0).max(8.64e15).nullable().optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('update_history'),
        rid: z.string().min(1).max(200),
        r: z.boolean(),
        questionId: z.string().min(1).max(200).optional(),
        answeredAt: z.number().finite().min(0).max(8.64e15).optional(),
        dependsOnOpId: z.string().min(1).max(200).optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('clear_history'),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('clear_bank'),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('set_flag'),
        questionId: z.string().min(1).max(200),
        starred: z.boolean().optional(),
        mistakeHidden: z.boolean().optional(),
        updatedAt: z.number().finite().min(0).max(8.64e15).optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('restore_hidden_mistakes'),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('update_meta'),
        bankName: z.string().max(200).nullable().optional(),
        lastPracticeTime: z.number().finite().min(0).max(8.64e15).nullable().optional(),
    }),
    z.object({
        opId: z.string().min(1).max(200),
        op: z.literal('upsert_english_progress'),
        paperId: z.string().min(1).max(100),
        answers: EnglishAnswersRecordSchema,
        graded: z.boolean(),
        result: EnglishResultRecordSchema.nullable().optional(),
        updatedAt: z.number().finite().min(0).max(8.64e15).optional(),
    }),
]);
export type SyncMutation = z.infer<typeof SyncMutationSchema>;

export const SyncPushRequestSchema = z.object({
    mutations: z.array(SyncMutationSchema).max(2000),
});
export type SyncPushRequest = z.infer<typeof SyncPushRequestSchema>;
