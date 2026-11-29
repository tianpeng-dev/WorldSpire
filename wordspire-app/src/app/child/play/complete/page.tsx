"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChildShell, ErrorState, LoadingState, WSCard } from "@/components/child/ChildShell";
import { addDemoQuery, useChildQuery } from "@/components/child/useChildQuery";
import { apiRequest } from "@/lib/child/api";
import type { LearningCompletionDTO } from "@/types";

const DEMO_RESULT: LearningCompletionDTO = { stageId: "stage-fruit-2", mode: "learn", passed: true, score: 80, earnedStars: 5, newWords: 3, rewardVisual: "⭐", rewardName: "通关星星" };

export default function CompletePage() {
  const { ready, demo, params } = useChildQuery();
  const [result, setResult] = useState<LearningCompletionDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!ready || !params || demo) return;
    setError(null);
    const sessionId = params.get("sessionId");
    if (!sessionId) {
      setError("找不到学习记录，请返回课程。");
      return;
    }
    const controller = new AbortController();
    void apiRequest<LearningCompletionDTO>(`/api/learning/sessions/${encodeURIComponent(sessionId)}/complete`, { method: "POST", signal: controller.signal })
      .then(setResult)
      .catch(() => {
        if (!controller.signal.aborted) setError("结算暂时没有完成，请重试。" );
      });
    return () => controller.abort();
  }, [demo, params, ready, retry]);

  useEffect(() => {
    if (ready && demo) setResult(DEMO_RESULT);
  }, [demo, ready]);

  if (!ready || (!result && !error)) return <ChildShell active="map"><LoadingState label="小塔正在结算奖励…" /></ChildShell>;
  if (error) return <ChildShell active="map"><ErrorState message={error} onRetry={params?.get("sessionId") ? () => setRetry(value => value + 1) : undefined} /></ChildShell>;
  if (!result) return null;
  const review = result.mode === "review";
  const mapPath = review ? "/child/map?view=review" : `/child/map?stageId=${encodeURIComponent(result.stageId)}`;

  return (
    <ChildShell active={review ? "review" : "map"}>
      <section className="complete-page" aria-label="关卡结算">
        <h1 className="ws-title" style={{ fontSize: "42px" }}>{review ? "复习完成" : result.passed ? "关卡完成" : "再练一次"}</h1>
        {!result.passed && <p role="status">本关达到 {result.passPercent} 分可以解锁下一关。</p>}
        <div className="ws-hero complete-hero">
          <img src="/assets/mascot-word-spirit.jpg" alt="小塔" />
        </div>
        <div className="complete-stats">
          <WSCard className="complete-stat"><p className="complete-stat-label">得分</p><p className="complete-stat-value">{result.score}</p></WSCard>
          {!review && <WSCard className="complete-stat"><p className="complete-stat-label">星星</p><p className="complete-stat-value">+{result.earnedStars}</p></WSCard>}
          <WSCard className="complete-stat"><p className="complete-stat-label">新词</p><p className="complete-stat-value">{result.newWords}</p></WSCard>
        </div>
        <div className="complete-actions">
          <Link className="ws-button" href={addDemoQuery(mapPath, demo)}>{review ? "返回复习" : "返回课程"}</Link>
          <Link className="ws-button ws-button-secondary" href={addDemoQuery("/child/battle", demo)}>去对战</Link>
        </div>
      </section>
    </ChildShell>
  );
}
