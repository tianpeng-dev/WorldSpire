"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChildShell,
  ErrorState,
  LoadingState,
  AudioButton,
  OptionCard,
  StarBadge,
  WSButton,
  WSCard,
} from "@/components/child/ChildShell";
import ActivityQuestion from "@/components/child/ActivityQuestion";
import { addQuery, useChildQuery } from "@/components/child/useChildQuery";
import { apiRequest, isNetworkError } from "@/lib/child/api";
import { getDemoQuestion } from "@/lib/child/catalog";
import { speak } from "@/lib/child/audio";
import { enqueueSync, getLocalDB, getLocalSession, saveLocalAttempt } from "@/store/local-db";
import { attemptSchema } from "@/lib/http/contracts";
import type { ActivityAnswer } from "@/lib/learning/activity-contract";
import type { Attempt, AttemptResultDTO, LearningSessionDTO, QuestionDTO } from "@/types";

type PendingActivity = { questionId: string; latencyMs: number; idempotencyKey: string; activityAnswer: ActivityAnswer };

function savedAttempt(key: string, questionId: string): PendingActivity | null {
  const item = window.sessionStorage.getItem(key);
  if (item === null) return null;
  const parsed = attemptSchema.parse(JSON.parse(item));
  if ("activityAnswer" in parsed && parsed.questionId === questionId) return parsed;
  window.sessionStorage.removeItem(key);
  return null;
}

export default function PlayQuestionPage() {
  const router = useRouter();
  const { ready, demo, params } = useChildQuery();
  const [question, setQuestion] = useState<QuestionDTO | null>(null);
  const [session, setSession] = useState<LearningSessionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [startedAt, setStartedAt] = useState<number>(() => Date.now());
  const [pendingActivity, setPendingActivity] = useState<PendingActivity | null>(null);
  const [activityResult, setActivityResult] = useState<AttemptResultDTO | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const submittingActivity = useRef(false);

  const sessionId = params?.get("sessionId") ?? "demo-session";
  const pendingKey = `ws_activity_${sessionId}`;
  const index = Number(params?.get("index") ?? 0);
  const displayIndex = session?.currentIndex !== undefined ? session.currentIndex + 1 : index + 1;
  const totalQuestions = session?.totalQuestions ?? 5;

  useEffect(() => {
    if (!ready || !params) return;
    setAnswering(false);
    setError(null);
    setActivityError(null);
    setActivityResult(null);
    setPendingActivity(null);
    setStartedAt(Date.now());
    if (demo) {
      setQuestion(getDemoQuestion(index));
      setSession({ id: sessionId, stageId: params.get("stageId") ?? "stage-fruit-2", currentIndex: index, totalQuestions: 5, earnedStars: 2, question: getDemoQuestion(index) });
      return;
    }
    void apiRequest<LearningSessionDTO | { session: LearningSessionDTO }>(`/api/learning/sessions/${encodeURIComponent(sessionId)}`)
      .then((payload) => {
        const next = "session" in payload ? payload.session : payload;
        if (!next.question) {
          if (next.currentIndex >= next.totalQuestions) {
            router.replace(addQuery("/child/play/complete", { sessionId }));
          } else {
            setError("无法读取这一题，请回课程页面继续学习。");
          }
          return;
        }
        setSession(next);
        setQuestion(next.question);
        if (next.question.activity) {
          setPendingActivity(savedAttempt(pendingKey, next.question.id));
          window.sessionStorage.setItem(`ws_session_${sessionId}`, JSON.stringify(next));
          window.sessionStorage.setItem(`ws_question_${sessionId}`, JSON.stringify(next.question));
        }
      })
      .catch(async (loadError) => {
        if (!isNetworkError(loadError) && (typeof navigator === "undefined" || navigator.onLine)) {
          setError("题目暂时没有准备好，请回地图再试一次。");
          return;
        }
        const localSession = await getLocalSession(sessionId);
        const cachedSession = window.sessionStorage.getItem(`ws_session_${sessionId}`);
        const cachedQuestion = window.sessionStorage.getItem(`ws_question_${sessionId}`);
        if (!localSession || !cachedQuestion) {
          setError("当前题目还没有缓存，请联网后再试一次。");
          return;
        }
        const nextQuestion = JSON.parse(cachedQuestion) as QuestionDTO;
        const fallbackSession = cachedSession ? JSON.parse(cachedSession) as LearningSessionDTO : {
          id: sessionId,
          stageId: nextQuestion.stageId,
          currentIndex: index,
          totalQuestions: 5,
          earnedStars: 0,
          question: nextQuestion,
        };
        setSession({ ...fallbackSession, question: nextQuestion });
        setQuestion(nextQuestion);
        if (nextQuestion.activity) setPendingActivity(savedAttempt(pendingKey, nextQuestion.id));
      });
  }, [demo, index, params, pendingKey, ready, router, sessionId]);

  const optionToQuestion = useMemo(() => {
    if (!question) return new Map<string, string>();
    return new Map(question.options.map((option) => [option.id, option.label]));
  }, [question]);

  async function answer(optionId: string) {
    if (!question || answering) return;
    setAnswering(true);
    const optionLabel = optionToQuestion.get(optionId);
    const correct = optionLabel === question.translation;
    const nextIndex = index + 1;
    if (demo) {
      const path = correct ? "/child/play/correct" : "/child/play/wrong";
      router.push(addQuery(path, {
        sessionId,
        index: correct ? nextIndex : index,
        word: question.targetWord,
        translation: question.translation,
        visual: question.options.find((option) => option.id === optionId)?.visual,
        correctVisual: question.options.find((option) => option.label === question.translation)?.visual,
        stageId: question.stageId,
        complete: correct && nextIndex >= totalQuestions ? "1" : undefined,
      }, true));
      return;
    }

    const idempotencyKey = `${sessionId}:${question.id}:${optionId}`;
    const answeredAt = Date.now();
    const latencyMs = Math.min(120000, Math.max(0, answeredAt - startedAt));
    try {
      const result = await apiRequest<{
        correct: boolean;
        targetWord: string;
        translation: string;
        correctOption: { id: string; visual: string; label: string };
        earnedStars: number;
        sessionComplete: boolean;
        nextQuestion: QuestionDTO | null;
      }>(`/api/learning/sessions/${encodeURIComponent(sessionId)}/attempts`, {
        method: "POST",
        body: {
          questionId: question.id,
          optionId,
          latencyMs,
          idempotencyKey,
        },
      });
      router.push(addQuery(result.correct ? "/child/play/correct" : "/child/play/wrong", {
        sessionId,
        index: nextIndex,
        word: result.targetWord,
        translation: result.translation,
        visual: question.options.find((option) => option.id === optionId)?.visual,
        correctVisual: result.correctOption.visual,
        mode: session?.mode,
        complete: result.sessionComplete ? "1" : undefined,
      }));
    } catch (submitError) {
      if (isNetworkError(submitError) || (typeof navigator !== "undefined" && !navigator.onLine)) {
        if (question.type && question.type !== "picture_pick") {
          setAnswering(false);
          setError("这道题需要联网核对答案。联网后可继续本关。");
          return;
        }
        const childProfileId = window.sessionStorage.getItem("ws_child_profile_id");
        if (childProfileId) {
          try {
            const { deviceId } = await getLocalDB();
            const attempt: Attempt = {
              id: idempotencyKey,
              sessionId,
              questionId: question.id,
              correct,
              latencyMs,
              answeredAt,
              syncStatus: "local_dirty",
            };
            await saveLocalAttempt(attempt);
            await enqueueSync({
              childProfileId,
              entity: "attempts",
              entityId: attempt.id,
              op: "insert",
              version: Math.floor(answeredAt / 1000),
              deviceId,
              status: "local_dirty",
              payload: {
                sessionId,
                questionId: question.id,
                correct,
                latencyMs,
                answeredAt,
                selectedIndex: question.options.findIndex((option) => option.id === optionId),
                optionId,
                idempotencyKey,
                targetWord: question.targetWord,
              },
            });
            router.push(addQuery(correct ? "/child/play/correct" : "/child/play/wrong", {
              sessionId,
              index: nextIndex,
              word: question.targetWord,
              translation: question.translation,
              visual: question.options.find((option) => option.id === optionId)?.visual,
              correctVisual: question.options.find((option) => option.label === question.translation)?.visual,
              mode: session?.mode,
              offline: "1",
            }));
            return;
          } catch {
            // Fall through to the visible retry state when local storage is unavailable.
          }
        }
      }
      setAnswering(false);
      setError("答案没有送出去，请检查网络后再试一次。" );
    }
  }

  async function submitActivity(answer: ActivityAnswer) {
    if (!question?.activity || submittingActivity.current) return;
    const attempt = pendingActivity ?? {
      questionId: question.id, activityAnswer: answer, idempotencyKey: `${sessionId}:${question.id}`,
      latencyMs: Math.min(120000, Math.max(0, Date.now() - startedAt)),
    };
    submittingActivity.current = true;
    setActivityError(null);
    setAnswering(true);
    try {
      window.sessionStorage.setItem(pendingKey, JSON.stringify(attempt));
      setPendingActivity(attempt);
      const result = await apiRequest<AttemptResultDTO>(`/api/learning/sessions/${encodeURIComponent(sessionId)}/attempts`, {
        method: "POST", body: attempt,
      });
      if (!result.activityFeedback) throw new Error("学习服务未返回活动反馈");
      window.sessionStorage.removeItem(pendingKey);
      setPendingActivity(null);
      setActivityResult(result);
    } catch (failure) {
      setActivityError(isNetworkError(failure) ? "作答已保留。联网后可以重试提交。" : "提交未完成，请重试或返回课程。");
    } finally {
      submittingActivity.current = false;
      setAnswering(false);
    }
  }

  function continueActivity(result: AttemptResultDTO) {
    if (result.sessionComplete) {
      router.push(addQuery("/child/play/complete", { sessionId }));
      return;
    }
    if (!result.nextQuestion || !session) throw new Error("会话缺少下一题");
    const next = { ...session, currentIndex: session.currentIndex + 1, earnedStars: result.earnedStars, question: result.nextQuestion };
    setSession(next);
    setQuestion(result.nextQuestion);
    setActivityResult(null);
    setStartedAt(Date.now());
    window.sessionStorage.setItem(`ws_session_${sessionId}`, JSON.stringify(next));
    window.sessionStorage.setItem(`ws_question_${sessionId}`, JSON.stringify(result.nextQuestion));
  }

  if (!ready || (!question && !error)) return <ChildShell active="map"><LoadingState label="小塔正在出题…" /></ChildShell>;
  if (error || !question) return <ChildShell active="map"><ErrorState message={error ?? undefined} /></ChildShell>;

  return (
    <ChildShell active={session?.mode === "review" ? "review" : "map"}>
      <section className="quiz-question" aria-label="闯关答题">
        <header className="quiz-header">
          <span className="ws-badge">第 {displayIndex} / {totalQuestions} 题</span>
          {session?.mode === "review" ? <span className="ws-badge">复习</span> : <StarBadge>{session?.earnedStars ?? 0} 星</StarBadge>}
        </header>
        {question.activity ? (
          activityResult?.activityFeedback ? (
            <WSCard className="quiz-prompt" aria-live="polite">
              <h2>{activityResult.correct ? "答对了" : "看看可以怎么做"}</h2>
              <p>{activityResult.activityFeedback.explanation}</p>
              <ol aria-label="作答反馈">
                {activityResult.activityFeedback.expectedLabels.map((label, index) => (
                  <li key={index}>{activityResult.activityFeedback?.correctSteps[index] ? "正确" : "可以改为"} · {label}</li>
                ))}
              </ol>
              {activityResult.activityFeedback.usedTranscript && <p>本题使用了听力文字提示。</p>}
              <WSButton type="button" onClick={() => continueActivity(activityResult)}>
                {activityResult.sessionComplete ? "查看练习结果" : "下一题"}
              </WSButton>
            </WSCard>
          ) : (
            <>
              <ActivityQuestion key={question.id} activity={question.activity} disabled={answering || pendingActivity !== null}
                onSubmit={answer => void submitActivity(answer)} />
              {activityError && <ErrorState message={activityError} onRetry={pendingActivity ? () => void submitActivity(pendingActivity.activityAnswer) : undefined} />}
              {pendingActivity && !activityError && !answering && <WSButton type="button" onClick={() => void submitActivity(pendingActivity.activityAnswer)}>继续提交作答</WSButton>}
              {answering && <p role="status">正在提交…</p>}
            </>
          )
        ) : <><WSCard className="quiz-prompt">
          <p>{question.type === "meaning_match" ? "选出这个词的意思" : "点击正确的图片"}</p>
          <h2 className="ws-title">{question.targetWord}</h2>
          <AudioButton onClick={() => speak(question.targetWord, question.promptAudioUrl)} />
        </WSCard>
        <div className="quiz-options" aria-label="答案选项">
          {question.options.map((option) => (
            <OptionCard
              key={option.id}
              visual={option.visual}
              label={option.label}
              disabled={answering}
              onClick={() => void answer(option.id)}
            />
          ))}
        </div></>}
      </section>
    </ChildShell>
  );
}
