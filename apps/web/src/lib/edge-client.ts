"use client";

import { ExamGenResultSchema, type ExamGenRequest, CvFeedbackResultSchema, CvDescribeResultSchema, type CvDescribeRequest, DocumentDraftSchema, InterviewQuestionsResultSchema, InterviewScoreResultSchema, SlidesDraftSchema, type CvLanguage, type InterviewLevel, type WritingRequest } from "@unimate/core";
import type { AgentMode } from "@unimate/core";
import { z } from "zod";
import { assistantReplySchema } from "@unimate/core";
import { callEdge, askResultSchema, flashcardsResultSchema, processResponseSchema, transcribeResponseSchema, importResourceResponseSchema, resourceUrlResponseSchema, quizResultSchema, summaryResultSchema, type EdgeResult } from "./edge";
import { getBrowserClient } from "./supabase/browser";
import { BackendNotConfiguredError, getSupabaseEnv } from "./supabase/env";

function deps() {
  const env = getSupabaseEnv();
  if (!env) throw new BackendNotConfiguredError();
  return {
    baseUrl: env.url,
    anonKey: env.anonKey,
    getAccessToken: async () => (await getBrowserClient().auth.getSession()).data.session?.access_token ?? null,
  };
}

const call = <S extends z.ZodType>(name: Parameters<typeof callEdge>[1], body: Record<string, unknown>, schema: S): Promise<EdgeResult<z.infer<S>>> =>
  callEdge(deps(), name, body, schema);

export const processDocument = (documentId: string, ocrPages?: { page: number; text: string }[]) =>
  call("process-document", { documentId, ...(ocrPages?.length ? { ocrPages } : {}) }, processResponseSchema);
export const transcribeLecture = (path: string, mime: string, language: string) => call("transcribe-lecture", { path, mime, language }, transcribeResponseSchema);
export const askDocument = (documentId: string, question: string, conversationId?: string) =>
  call("ask-document", { documentId, question, ...(conversationId ? { conversationId } : {}) }, askResultSchema);
export const generateSummary = (documentId: string, kind: "short" | "detailed" | "exam", language?: string) =>
  call("generate-study-material", { documentId, type: "summary", kind, ...(language ? { language } : {}) }, summaryResultSchema);
export const generateQuizMaterial = (documentId: string, count?: number, language?: string) =>
  call("generate-study-material", { documentId, type: "quiz", ...(count ? { count } : {}), ...(language ? { language } : {}) }, quizResultSchema);
export const generateFlashcardMaterial = (documentId: string, count?: number, language?: string) =>
  call("generate-study-material", { documentId, type: "flashcards", ...(count ? { count } : {}), ...(language ? { language } : {}) }, flashcardsResultSchema);
export const importResource = (resourceId: string) => call("import-resource", { resourceId }, importResourceResponseSchema);
export const resourceUrl = (resourceId: string) => call("resource-url", { resourceId }, resourceUrlResponseSchema);
export const cvFeedback = (cvId: string, o: { opportunityId?: string; outputLanguage?: CvLanguage } = {}) =>
  call("cv-feedback", { cvId, ...(o.opportunityId ? { opportunityId: o.opportunityId } : {}), ...(o.outputLanguage ? { outputLanguage: o.outputLanguage } : {}) }, CvFeedbackResultSchema);
export const interviewQuestions = (role: string, level: InterviewLevel, outputLanguage?: CvLanguage, count?: number) =>
  call("interview-prep", { mode: "questions", role, level, ...(outputLanguage ? { outputLanguage } : {}), ...(count ? { count } : {}) }, InterviewQuestionsResultSchema);
export const interviewScore = (role: string, level: InterviewLevel, question: string, answer: string, outputLanguage?: CvLanguage) =>
  call("interview-prep", { mode: "score", role, level, question, answer, ...(outputLanguage ? { outputLanguage } : {}) }, InterviewScoreResultSchema);

const writingResultSchema = z.object({ kind: z.string(), result: z.union([SlidesDraftSchema, DocumentDraftSchema]) });
export const writeAssignment = (req: WritingRequest) => call("write-assignment", req, writingResultSchema);
/** Teacher: AI-drafted exam questions with their answer key (same function as mobile). The reply is parsed, never trusted. */
export const generateExamQuestions = (req: ExamGenRequest) => call("generate-exam", req as Record<string, unknown>, ExamGenResultSchema);
/** AI "write description" for one CV field (same function as mobile). Context is non-PII only. */
export const cvDescribe = (req: CvDescribeRequest) => call("cv-describe", req as Record<string, unknown>, CvDescribeResultSchema);

/** AI assistant chat (modes + opt-in memory). `history` = last 20 turns before `message`. */
export const askAssistant = (req: { mode: AgentMode; message: string; history: { role: "user" | "assistant"; content: string }[]; documentId?: string; language?: string }) =>
  call("assistant", req, assistantReplySchema);
